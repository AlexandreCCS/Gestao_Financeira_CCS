// [25/10/2026 - Alexandre Carvalho] FASE 2 QUALITY - "BAIXAR E CONCILIAR" (BXC): a baixa nasce da linha do extrato ja importada no Mega
// e sai conciliada na mesma transacao. Esta rota e o MOTOR DE CASAMENTO + a execucao (procedures CCS_P_GFIN_BXC*), a trilha/estorno,
// os pedidos de liberacao de encargos (Odette), o de-para dos movimentos reais (tarifas), a configuracao, o comprovante com OCR e o ROBO.
// Desenho: Instrucoes/Gestor_Financeiro_Baixa_e_Conciliacao_Fase2.md. SQL: sql/29, 30, 31 (bxc_*).
//
// Regras do motor, na ordem (cada linha pendente do extrato vira UM item e um titulo nunca e usado em dois itens):
//   ignorada (CCS_TB_GFIN_BXC_IGNORA) -> fora | APL/RESG/APLICACAO/RESG2/REND2 -> informativo | TPD com de-para ativo -> 'real'
//   lancamento do Mega com o mesmo valor, natureza espelhada e ate BXC_JANELA_DIAS -> 'conciliar' | linha COB -> 'lote' (soma de baixas
//   do retorno) | senao titulos em aberto: identidade (documento/nosso numero/nome no historico) > valor exato = saldo > valor = saldo +
//   encargos pela regra do titulo (ou - desconto) > soma de ate BXC_MAX_TITULOS titulos do mesmo agente | nada -> 'decidir' com candidatos.
//   Confianca alta = identidade ou nome confere; media = so a aritmetica fecha; baixa = aproximado. 'pronto' = alta ou media.
// Texto que vai para o SOAP: so ASCII e sem aspas simples. O usuario do Mega e o sub do token (nunca vem do corpo).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multipart from '@fastify/multipart';
import { megaQuery, megaExec } from '../soap/mega.js';
import { lerComprovante, confereComprovante } from './bxcOcr.js';

const MOD_OPERA = 'BAIXAS_CONCILIACAO', MOD_ENCARGOS = 'LIBERA_ENCARGOS';
const INFORMATIVOS = new Set(['APL', 'RESG', 'APLICACAO', 'RESG2', 'REND2', 'REND']);
// [28/10/2026] Itau Aplic Aut Mais: o lote da APLICACAO vem com categorias 000-007 (REND 000 liquido saindo, APLICACAO 001, RESG2 003, REND2 005
// bruto, IOF 006, IR 007) e e importado na mesma conta da c/c; fecha em zero. A entrada real do rendimento e a RESG C "REND PAGO APLIC AUT MAIS"
// da c/c, lancada pelo liquido via de-para COM "historico contem". IR/IOF desse lote ja estao descontados no liquido: nunca lancar.
const loteAplicacao = l => l.banco === 341 && /^00[0-7]$/.test(l.tpdb || '');
const motivoAplic = l => /APR D-1/i.test(l.hist) ? 'Previa do rendimento (arquivo do dia anterior): nao lancar'
  : l.tpd === 'REND' ? 'Rendimento liquido saindo da aplicacao: a entrada na conta e a linha REND PAGO APLIC AUT MAIS'
  : ['IR', 'IOF'].includes(l.tpd) ? `${l.tpd} do rendimento da aplicacao: ja descontado no liquido, nao lancar`
  : 'Aplicacao automatica / rendimento: movimento interno do banco';
// [03/11/2026] CHEQUE RECEBIDO DEVOLVIDO: a linha CHRD ("DEV CH NAC|DEP <banco> <n. cheque> <alinea>") nunca e pagamento nem conciliacao
// (o motor achava guias de ISS ou um 708 "CHDV FEIRAO DE DEBITO" de mesmo valor). Vira informativo com o cheque casado em CUS_FIN_CHEQUESCRE
// (banco + numero + valor) e as parcelas que ele baixou; o tratamento (reabrir, marcar D, aviso, 971) e o processo do cheque devolvido (sql/37).
const RX_CHRD = /DEV CH (NAC|DEP) (\d{3}) (\d+) (\d+)/;
async function chequesDevolvidos(linhas) {
  const chrd = linhas.map(l => ({ l, m: l.tpd === 'CHRD' ? (l.hist || '').match(RX_CHRD) : null })).filter(x => x.m);
  const out = new Map();
  if (!chrd.length) return out;
  const pares = [...new Set(chrd.map(x => `(LPAD(C.BAN_IN_NUMERO,3,'0') = '${x.m[2]}' AND LTRIM(C.CHEQR_IN_NUMEROCHEQUE,'0') = '${x.m[3].replace(/^0+/, '') || '0'}')`))];
  const chs = await megaQuery(`SELECT C.CUS_IN_SEQUENCIA SEQ, LPAD(C.BAN_IN_NUMERO,3,'0') BCO, LTRIM(C.CHEQR_IN_NUMEROCHEQUE,'0') NUM, C.CHEQR_RE_VALOR VL, C.CHEQR_CH_STATUS ST, SUBSTR(C.CHEQR_ST_STATUS,1,40) OBS, TO_CHAR(C.CHEQR_DT_DATAPRE,'YYYY-MM-DD') PRE, C.AGN_IN_CODIGO AGN, (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,50) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = C.AGN_IN_CODIGO) NOME FROM MEGA.CUS_FIN_CHEQUESCRE C WHERE ${pares.join(' OR ')}`);
  const seqs = [...new Set(chs.map(c => num(c.SEQ)))];
  const ocos = seqs.length ? await megaQuery(`SELECT O.CUS_IN_SEQUENCIA SEQ, O.MOV_IN_NUMLANCTO_REF REF, SUBSTR(O.CUSO_ST_OCORRENCIA,1,90) OCO, O.CUSO_RE_VALOR VL FROM MEGA.CUS_FIN_CHEQUESCRE_OCO O WHERE UPPER(O.CUSO_ST_TPCONTA) = 'RECEBER' AND O.CUS_IN_SEQUENCIA IN (${seqs.join(',')}) ORDER BY O.CUSO_IN_CODIGO`) : [];
  for (const { l, m } of chrd) {
    const ok = chs.filter(c => c.BCO === m[2] && c.NUM === (m[3].replace(/^0+/, '') || '0') && Math.abs(num(c.VL) - l.vl) < 0.005);
    const c = ok.length === 1 ? ok[0] : null;
    // parcelas baixadas pelo cheque e ainda nao estornadas (a ocorrencia de estorno repete o REF da baixa)
    const est = new Set(ocos.filter(o => c && num(o.SEQ) === num(c.SEQ) && /^ESTORNO/.test(o.OCO)).map(o => o.REF));
    const tits = c ? ocos.filter(o => num(o.SEQ) === num(c.SEQ) && /^BAIXA/.test(o.OCO) && !est.has(o.REF)).map(o => (o.OCO.match(/RECEBER\s+(\S+)/) || [])[1]).filter(Boolean) : [];
    out.set(l.cba, { tipo: m[1], banco: m[2], numero: m[3], alinea: m[4], cheque: c ? { seq: num(c.SEQ), agn: num(c.AGN), nome: c.NOME || '', status: c.ST, obs: c.OBS || '', bom_para: c.PRE } : null, candidatos: ok.length, titulos: tits });
  }
  return out;
}
// [03/11/2026] regras da recuperacao de despesas (711): historico do extrato contem X -> classe/CC/agente (tela Configurar)
async function regrasRecDesp() {
  const rows = await megaQuery(`SELECT R.REG_IN_CODIGO ID, R.REG_ST_HIST_LIKE H, R.CLA_IN_REDUZIDO CLA, R.CCF_IN_REDUZIDO CC, R.AGN_IN_CODIGO AGN, R.REG_ST_DESCRICAO D, R.REG_CH_ATIVO AT, (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,50) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = R.AGN_IN_CODIGO) NOME FROM MEGA.CCS_TB_GFIN_BXC_RECDESP_REGRA R ORDER BY R.REG_IN_CODIGO`);
  return rows.map(r => ({ id: num(r.ID), hist_like: r.H || '', classe: num(r.CLA), ccusto: num(r.CC), agn: r.AGN ? num(r.AGN) : null, agn_nome: r.NOME || '', descricao: r.D || '', ativo: r.AT === 'S' }));
}
const motivoChdev = (d, P) => {
  const cab = `Cheque devolvido ${d.banco}/${d.numero}, alinea ${d.alinea}`;
  if (!d.cheque) return `${cab}: ${d.candidatos ? `${d.candidatos} cheques com esse banco/numero/valor, confira no cadastro de cheques` : 'nenhum cheque recebido com esse banco, numero e valor'}. Nao baixar nem conciliar por aqui.`;
  const ch = d.cheque;
  return `${cab}: cheque ${ch.seq} de ${ch.nome} (${ch.agn}), bom para ${ch.bom_para}, ${ch.status === 'D' ? `ja marcado D (${ch.obs})` : 'ainda nao marcado D'}. `
    + `${d.titulos.length ? `Parcelas baixadas por ele que serao reabertas: ${d.titulos.join(', ')}. ` : 'Nenhuma parcela baixada por ele em aberto de estorno. '}`
    + `Use "Tratar devolucao": lanca a acao ${P.chd.acao} conciliada com esta linha${P.chd.reabre ? ' e reabre as parcelas' : ''}. A nova baixa das parcelas e feita como hoje.`;
};
const chdevTratavel = (it, P) => !!it.chdev?.cheque && it.data >= P.chd.desde && it.valor_banco <= P.chd.teto;
const TPD_FIN_MAP = { PGTO: 'PGTOM', DEPP: 'DEPR' };
const UPLOADS = path.resolve(process.env.BXC_UPLOADS || 'uploads/bxc');

const num = v => Number(v || 0);
const r2 = v => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const f2 = v => r2(v).toFixed(2);
const ascii = (s, max) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, ' ').replace(/'/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const dt = s => `TO_DATE('${s}','YYYY-MM-DD')`;
const isoHoje = () => new Date().toISOString().slice(0, 10);
const addDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dias = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86400000);
// [30/11/2026] datas DD/MM que o banco escreve no historico da linha (Itau PIX QRS: "PIX QRS MANOEL MESS31/10", colado no nome) e se uma delas
// e a data do lancamento (e nao a da linha). Dia 01-31 e mes 01-12; "31/10/2026" tambem conta. Sem data no historico = false (nao muda nada).
const datasDoHist = h => [...String(h || '').matchAll(/(\d{2})\/(\d{2})(?!\d)/g)].filter(x => +x[1] >= 1 && +x[1] <= 31 && +x[2] >= 1 && +x[2] <= 12).map(x => `${x[1]}/${x[2]}`);
// So conta data DIFERENTE da data da propria linha: "CARLOS 18/11" numa linha de 18/11 nao diz nada novo (medido em 30/11: promovia linhas
// de nivel 3 com 2 lancamentos de mesmo valor no dia). "MESS31/10" numa linha de 03/11 diz que o PIX foi em 31/10.
const ddmm = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const dataNoHist = (linha, m) => !!m?.data && !!linha?.data && ddmm(m.data) !== ddmm(linha.data) && datasDoHist(linha.hist).includes(ddmm(m.data));
const isAdmin = u => u?.perm === 'A';
const temModulo = (u, cod) => isAdmin(u) || (u?.modulos || []).some(m => m.codigo === cod);
const ehData = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const RX_ID = /^(\d{1,6})\.(\d{1,6})\.(\d{1,12})$/;

// ---------------------------------------------------------------------------------------------------- parametros
let cacheParams = { t: 0, v: null };
export async function params() {
  if (cacheParams.v && Date.now() - cacheParams.t < 60_000) return cacheParams.v;
  const rows = await megaQuery(`SELECT PARAM_ST_CHAVE K, PARAM_RE_VALOR V FROM MEGA.CCS_TB_GFIN_PARAM WHERE PARAM_ST_CHAVE LIKE 'BXC_%' OR PARAM_ST_CHAVE LIKE 'CB_%'`);
  const v = {};
  for (const r of rows) v[r.K] = num(r.V);
  const p = {
    tolerancia: v.BXC_TOLERANCIA ?? 1, tetoRobo: v.BXC_TETO_ROBO ?? 50000, roboAtivo: (v.BXC_ROBO_ATIVO ?? 0) === 1, usuRobo: v.BXC_USU_ROBO ?? 0,
    janela: v.BXC_JANELA_DIAS ?? 5, titAntes: v.BXC_TIT_DIAS_ANTES ?? 90, titDepois: v.BXC_TIT_DIAS_DEPOIS ?? 30, maxTitulos: v.BXC_MAX_TITULOS ?? 6,
    // [26/10/2026] conciliacao bancaria: dias aceitos no nivel 2 (com identidade) e janela de sugestao (limitada a janela da procedure)
    diasForte: v.CB_DIAS_FORTE ?? 2, janelaCb: Math.min(v.CB_JANELA ?? 5, v.BXC_JANELA_DIAS ?? 5),
    exigeComprov: (v.BXC_EXIGE_COMPROV ?? 0) === 1, comprovAcima: v.BXC_COMPROV_ACIMA ?? 0, bruto: v,
    autoCob: (v.BXC_AUTO_COB ?? 0) === 1, usuCob: v.BXC_USU_COB ?? 0,   // [29/10/2026] robo da cobranca
    // [03/11/2026] cheque recebido devolvido (linha CHRD do extrato x CUS_FIN_CHEQUESCRE): sql/37
    chd: { ativo: (v.BXC_CHD_ATIVO ?? 0) === 1, usu: v.BXC_CHD_USU ?? 0, desde: String(v.BXC_CHD_DESDE ?? 20261023).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'), teto: v.BXC_CHD_TETO ?? 10000, janela: v.BXC_CHD_JANELA ?? 90,
      reabre: (v.BXC_CHD_REABRE ?? 1) === 1, marca: (v.BXC_CHD_MARCA ?? 1) === 1, whats: (v.BXC_CHD_WHATS ?? 0) === 1, zapLista: v.BXC_CHD_ZAP_LISTA ?? 11,
      acao: v.BXC_CHD_ACAO ?? 971, classe: v.BXC_CHD_CLASSE ?? 0, ccusto: v.BXC_CHD_CCUSTO ?? 0 },
  };
  cacheParams = { t: Date.now(), v: p };
  return p;
}

// ---------------------------------------------------------------------------------------------------- encargos
// Devolve { valor, juros, multa, desconto } que fecham o valor do banco para UM titulo, ou null se a regra do titulo nao explica a diferenca.
// Receber: juros = saldo x %juros/100/30 x dias de atraso + multa = saldo x %multa/100 (apenas em atraso). Pagar: a multa vira juros.
// Desconto: valor < saldo e a diferenca cabe no % de desconto ate a data base (ou e menor que a tolerancia).
export function calcEncargos(tipo, t, valorBanco, dataBanco, P) {
  const saldo = r2(t.saldo), vl = r2(valorBanco), tol = P.tolerancia;
  if (saldo <= 0 || vl <= 0) return null;
  const atraso = Math.max(0, dias(dataBanco, t.venc));
  if (Math.abs(vl - saldo) < 0.005) return { valor: saldo, juros: 0, multa: 0, desconto: 0, atraso };
  if (vl > saldo) {
    let juros = atraso > 0 ? r2(saldo * num(t.pjur) / 100 / 30 * atraso) : 0;
    let multa = atraso > 0 ? r2(saldo * num(t.pmul) / 100) : 0;
    if (tipo === 'P') { juros = r2(juros + multa); multa = 0; }
    const resid = r2(vl - (saldo + juros + multa));
    if (Math.abs(resid) > tol) return null;
    juros = r2(juros + resid);
    if (juros < 0) { multa = r2(multa + juros); juros = 0; if (multa < 0) return null; }
    return { valor: saldo, juros, multa, desconto: 0, atraso };
  }
  const desconto = r2(saldo - vl);
  const permitido = t.dtdesc && dataBanco <= t.dtdesc ? Math.max(r2(saldo * num(t.pdesc) / 100), r2(num(t.vdesc))) : r2(num(t.vdesc));
  if (desconto <= permitido + 0.005 || desconto <= tol) return { valor: vl, juros: 0, multa: 0, desconto, atraso };
  return null;
}

// palavras do historico do banco que identificam o agente (tira verbos/siglas do banco); nome confere se alguma esta no nome/fantasia
const palavras = h => String(h || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/\b(BOLETO|PAGO|PIX|ENVIADO|RECEBIDO|TRANSF|TRANSFERENCIA|SISPAG|TED|DOC|PAG|PAGTO|PGTO|CRED|DEB|LIQ|LIQUIDACAO|COBRANCA|REM|NF|NFE|DEPOSITO|DEP|TITULO|REF|LTDA|EIRELI|S\/A|SA|ME|EPP|CIA|COM|IND|SERV)\b/g, ' ')
  .split(/[^A-Z0-9]+/).filter(w => w.length >= 4 && !/^\d+$/.test(w));
const nomeConfere = (hist, ...nomes) => { const ws = palavras(hist); if (!ws.length) return false; const n = nomes.filter(Boolean).join(' ').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); return ws.some(w => n.includes(w)); };
const numerosDe = s => [...String(s || '').matchAll(/\d{4,}/g)].map(m => m[0].replace(/^0+/, '')).filter(Boolean);
const identidade = (linha, t) => { const ns = numerosDe(linha.hist + ' ' + linha.doc); const alvo = [String(t.doc || '').replace(/^0+/, ''), String(t.nossonum || '').replace(/^0+/, '')].filter(x => x.length >= 4); return ns.some(n => alvo.some(a => a === n || (a.length >= 6 && n.endsWith(a)) || (n.length >= 6 && a.endsWith(n)))); };

const porAgente = lista => { const m = new Map(); for (const t of lista) { if (!m.has(t.agn_id)) m.set(t.agn_id, []); m.get(t.agn_id).push(t); } return [...m.values()]; };
// [28/10/2026] ate `limite` subconjuntos DIFERENTES cuja soma = alvo (para saber se a combinacao e unica); itens ordenados por valor desc
function combinacoes(itens, alvo, maxQt, limite = 2, orcamento = 60000) {
  if (limite <= 0) return [];
  const cents = itens.map(x => Math.round(x.vl * 100)), alvoC = Math.round(alvo * 100), saida = [];
  let nos = 0;
  const rec = (i, resto, pick) => {
    if (saida.length >= limite || nos++ > orcamento) return;
    if (resto === 0) { if (pick.length) saida.push(pick.map(k => itens[k])); return; }
    if (i >= cents.length || pick.length >= maxQt) return;
    let soma = 0; for (let k = i; k < cents.length && k < i + maxQt - pick.length; k++) soma += cents[k];
    if (soma < resto) return;
    if (cents[i] <= resto) { pick.push(i); rec(i + 1, resto - cents[i], pick); pick.pop(); }
    rec(i + 1, resto, pick);
  };
  rec(0, alvoC, []);
  return nos > orcamento ? [...saida, null].slice(0, limite) : saida;   // estourou o orcamento: trata como ambiguo
}

// subconjunto cuja soma = alvo (centavos), com poda e orcamento de nos; itens ja ordenados por valor desc
function subconjunto(itens, alvo, maxQt, orcamento = 150000) {
  const cents = itens.map(x => Math.round(x.vl * 100)), alvoC = Math.round(alvo * 100);
  let nos = 0, achado = null;
  const rec = (i, resto, pick) => {
    if (achado || nos++ > orcamento) return;
    if (resto === 0) { if (pick.length) achado = [...pick]; return; }
    if (i >= cents.length || pick.length >= maxQt) return;
    let soma = 0; for (let k = i; k < cents.length && k < i + maxQt - pick.length; k++) soma += cents[k];
    if (soma < resto) return;
    if (cents[i] <= resto) { pick.push(i); rec(i + 1, resto - cents[i], pick); pick.pop(); }
    rec(i + 1, resto, pick);
  };
  rec(0, alvoC, []);
  return achado ? achado.map(i => itens[i]) : null;
}

// ---------------------------------------------------------------------------------------------------- consultas do motor
async function contaInfo(agn) {
  const r = await megaQuery(`
    SELECT K.AGN_IN_CODIGO AGN, K.FIL_IN_CODIGO FIL, K.CTA_CH_ATIVA ATIVA, K.CTA_CH_ROBO ROBO, K.CTA_RE_TETO_ROBO TETO, K.CTA_IN_AGN_BANCO AGN_BANCO, NVL(K.CTA_CH_LOJA,'N') LOJA, K.CTA_IN_AGN_DINHEIRO DIN, K.CTA_ST_COMPL_DINHEIRO DINCOMPL,
           (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = K.CTA_IN_AGN_DINHEIRO) DINNOME,
           (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = K.AGN_IN_CODIGO) NOME,
           (SELECT MAX(C.BAN_IN_NUMERO) FROM MEGA.GLO_CONTASFIN C WHERE C.AGN_TAB_IN_CODIGO = 53 AND C.AGN_IN_CODIGO = K.AGN_IN_CODIGO AND C.AGN_TAU_ST_CODIGO = 'N') BANCO
      FROM MEGA.CCS_TB_GFIN_BXC_CONTA K WHERE K.AGN_IN_CODIGO = ${num(agn)}`);
  if (!r[0]) return null;
  const k = r[0];
  return { agn_id: num(k.AGN), nome: k.NOME || '', banco: k.BANCO ? num(k.BANCO) : null, fil_id: num(k.FIL), ativa: k.ATIVA === 'S', robo: k.ROBO === 'S', teto_robo: k.TETO ? num(k.TETO) : null, agn_banco: k.AGN_BANCO ? num(k.AGN_BANCO) : null, loja: k.LOJA === 'S',
    dinheiro: k.DIN ? { agn: num(k.DIN), nome: (k.DINNOME || '').trim(), compl: k.DINCOMPL || '' } : null };
}

export async function linhasPendentes(agn, ini, fim, filtro) {
  const rows = await megaQuery(`
    SELECT * FROM (
      SELECT B.CBA_IN_SEQUENCIA CBA, B.ORG_IN_CODIGO ORG, B.FIL_IN_CODIGO FIL, TO_CHAR(B.CBA_DT_DATA,'YYYY-MM-DD') DT, B.CBA_CH_NATUREZA NAT, B.CBA_RE_VALOR VL,
             B.TPD_ST_CODIGO TPD, B.TPDB_ST_CODIGO TPDB, SUBSTR(B.CBA_ST_HISTORICO,1,120) HIST, SUBSTR(B.CBA_ST_DOCUMENTO,1,60) DOC, B.CBA_ST_NOMEARQUIVO ARQ, B.BAN_IN_NUMERO BCO
        FROM MEGA.FIN_CONCILIACAO B
       WHERE B.AGN_IN_CODIGO = ${num(agn)} AND B.AGN_TAU_ST_CODIGO = 'N' AND NVL(B.CBA_CH_STATUS,'N') <> 'S' AND B.CON_IN_SEQUENCIAL IS NULL
         AND B.CBA_DT_DATA BETWEEN ${dt(ini)} AND ${dt(fim)} AND NVL(B.CBA_RE_VALOR,0) > 0
         AND NOT EXISTS (SELECT 1 FROM MEGA.CCS_TB_GFIN_BXC_IGNORA I WHERE I.CBA_IN_SEQUENCIA = B.CBA_IN_SEQUENCIA)
         ${filtro.nat ? `AND B.CBA_CH_NATUREZA = '${filtro.nat}'` : ''} ${filtro.tpd ? `AND B.TPD_ST_CODIGO = '${ascii(filtro.tpd, 10)}'` : ''}
       ORDER BY B.CBA_DT_DATA, B.CBA_IN_SEQUENCIA
    ) WHERE ROWNUM <= 3000`);
  return rows.map(r => ({ cba: num(r.CBA), org: num(r.ORG), fil: r.FIL ? num(r.FIL) : null, data: r.DT, nat: r.NAT, vl: r2(r.VL), tpd: r.TPD || '', tpdb: r.TPDB || '',
    hist: (r.HIST || '').trim(), doc: (r.DOC || '').trim(), arquivo: r.ARQ || '', banco: r.BCO ? num(r.BCO) : null }));
}

// [26/10/2026] contraparte do lancamento da conta (cliente/fornecedor do titulo baixado ou conta destino da transferencia), via
// FIN_REFERENCIAFIN: baixa = ORI, titulo = REF (705/706/adiantamentos); transferencia = MOV (self). Doc: Conciliacao_Bancaria_Contraparte_FIN_REFERENCIAFIN.md
const subCp = papel => `(SELECT MAX(SUBSTR(AG.AGN_ST_NOME,1,60) || ' ' || SUBSTR(NVL(AG.AGN_ST_FANTASIA,''),1,40)) KEEP (DENSE_RANK FIRST ORDER BY T.MOV_IN_NUMLANCTO)
     FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO T, MEGA.GLO_AGENTES AG
    WHERE R.${papel}ORG_TAB_IN_CODIGO = M.ORG_TAB_IN_CODIGO AND R.${papel}ORG_PAD_IN_CODIGO = M.ORG_PAD_IN_CODIGO AND R.${papel}ORG_IN_CODIGO = M.ORG_IN_CODIGO
      AND R.${papel}ORG_TAU_ST_CODIGO = M.ORG_TAU_ST_CODIGO AND R.${papel}MOV_TAB_IN_CODIGO = M.MOV_TAB_IN_CODIGO AND R.${papel}MOV_SEQ_IN_CODIGO = M.MOV_SEQ_IN_CODIGO
      AND R.${papel}MOV_IN_NUMLANCTO = M.MOV_IN_NUMLANCTO
      AND T.ORG_TAB_IN_CODIGO = R.REF_ORG_TAB_IN_CODIGO AND T.ORG_PAD_IN_CODIGO = R.REF_ORG_PAD_IN_CODIGO AND T.ORG_IN_CODIGO = R.REF_ORG_IN_CODIGO
      AND T.ORG_TAU_ST_CODIGO = R.REF_ORG_TAU_ST_CODIGO AND T.MOV_TAB_IN_CODIGO = R.REF_MOV_TAB_IN_CODIGO AND T.MOV_SEQ_IN_CODIGO = R.REF_MOV_SEQ_IN_CODIGO
      AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO AND T.AGN_IN_CODIGO <> M.AGN_IN_CODIGO
      AND AG.AGN_TAB_IN_CODIGO = T.AGN_TAB_IN_CODIGO AND AG.AGN_PAD_IN_CODIGO = T.AGN_PAD_IN_CODIGO AND AG.AGN_IN_CODIGO = T.AGN_IN_CODIGO)`;

// [28/10/2026] o mesmo, devolvendo o CODIGO do agente da outra ponta (na transferencia 712 = a outra conta)
const subCpAgn = papel => subCp(papel).replace(/^\(SELECT MAX\(.*?\) KEEP/, '(SELECT MAX(T.AGN_IN_CODIGO) KEEP');

export async function movsPendentes(agn, ini, fim) {
  const rows = await megaQuery(`
    SELECT M.ORG_IN_CODIGO ORG, M.MOV_SEQ_IN_CODIGO SEQ, M.MOV_IN_NUMLANCTO LANC, TO_CHAR(M.MOV_DT_DATADOCTO,'YYYY-MM-DD') DT, M.MOV_CH_NATUREZA NAT, M.MOV_RE_VALOR VL,
           M.TPD_ST_CODIGO TPD, M.MOV_ST_DOCUMENTO DOC, SUBSTR(NVL(M.MOV_ST_COMPLHIST,''),1,100) HIST, M.ACAO_IN_CODIGO ACAO,
           COALESCE(${subCp('ORI_')}, ${subCp('')}) CP, COALESCE(${subCpAgn('ORI_')}, ${subCpAgn('')}) CPA
      FROM MEGA.FIN_MOVIMENTO M
     WHERE M.AGN_IN_CODIGO = ${num(agn)} AND M.AGN_TAU_ST_CODIGO = 'N' AND M.MOV_TAB_IN_CODIGO = 352 AND NVL(M.MOV_CH_CONCILIADO,'N') = 'N' AND M.CON_IN_SEQUENCIAL IS NULL
       AND NVL(M.MOV_CH_SITUACAO,'A') <> 'C' AND NVL(M.MOV_BO_PREVISAO,'N') = 'N' AND M.MOV_DT_DATADOCTO BETWEEN ${dt(ini)} AND ${dt(fim)}`);
  return rows.map(r => ({ org: num(r.ORG), seq: num(r.SEQ), lancto: num(r.LANC), data: r.DT, nat: r.NAT, vl: r2(r.VL), tpd: r.TPD || '', doc: r.DOC || '', hist: r.HIST || '', acao: num(r.ACAO),
    contraparte: (r.CP || '').trim(), cp_agn: r.CPA ? num(r.CPA) : null, usado: false }));
}

// [23/11/2026] CONTA DE LOJA: o adiantamento (704) lancado pela tela de adiantamento do Mega nao tem FIN_REFERENCIAFIN com o cliente
// (contraparte vazia); o cliente esta no outro movimento da MESMA acao (ACAOM). So para a soma por cliente das lojas (passo 4b do motor).
// tipo do lancamento compativel com a linha do banco da loja (medido em 21725: REDE = CARCRED/CARDEB; PIX = PIX + adiantamento; deposito em
// dinheiro nunca e PIX nem cartao). Sem regra para a linha = qualquer tipo.
const CARTAO = new Set(['CARCRED', 'CARDEB']);
function compativelLoja(l, m) {
  const h = String(l.hist || '').toUpperCase();
  if (/^REDE\b/.test(h)) return CARTAO.has(m.tpd);
  if (/\bPIX\b/.test(h)) return !CARTAO.has(m.tpd);
  if (/\bDEP\b.*\bDIN\b|\bDINHEIRO\b/.test(h)) return !CARTAO.has(m.tpd) && m.tpd !== 'PIX';
  return true;
}
// [30/11/2026] passo 4c do motor: linha de SAIDA (D) que ja foi paga no Mega por 2+ lancamentos da conta ainda nao conciliados (705 de varias
// parcelas baixadas a mao, pagas pelo banco num boleto/PIX so). Devolve { movs, conf, nivel, como } ou null (segue para os titulos em aberto).
//   (a) lancamentos do MESMO fornecedor (contraparte) cuja soma = linha, combinacao UNICA no conjunto de todos os fornecedores -> media, marcado;
//   (b) senao combinacao UNICA de 2 a 4 lancamentos do MESMO dia da linha, e nenhum titulo em aberto com saldo = linha -> baixa, desmarcado.
//   Fora do pool: transferencia (712, tem a regra da outra ponta) e lancamento que tem linha PROPRIA do banco com o mesmo valor (a linha grande
//   nao pode roubar o lancamento de uma linha menor que ainda vai casar 1 x 1 no passo 3; as linhas sao processadas da maior para a menor).
function saidaJaBaixada(l, movs, rivaisPool, candP, P) {
  const temLinhaPropria = m => rivaisPool.some(o => o.cba !== l.cba && !o.casada && o.nat === l.nat && Math.abs(o.vl - m.vl) < 0.005 && Math.abs(dias(o.data, m.data)) <= P.janela);
  const pool = movs.filter(m => !m.usado && m.nat === 'C' && m.acao !== 712 && m.vl > 0 && m.vl < l.vl && Math.abs(dias(m.data, l.data)) <= P.janela && !temLinhaPropria(m));
  if (pool.length < 2) return null;
  const fecham = [];
  for (const g of porAgente(pool.filter(m => m.cp_agn).map(m => ({ ...m, agn_id: m.cp_agn })))) {
    if (g.length < 2 || g.length > 40) continue;
    const c = combinacoes([...g].sort((a, b) => b.vl - a.vl), l.vl, 10, 2);
    if (c.length !== 1 || !c[0]) { if (c.length > 1) return null; continue; }   // o mesmo fornecedor fecha de 2 jeitos: a usuaria decide pela busca
    fecham.push(c[0]);
    if (fecham.length > 1) return null;                                          // 2 fornecedores fecham: ambiguo
  }
  const deMovs = sel => sel.map(x => movs.find(m => m.org === x.org && m.seq === x.seq && m.lancto === x.lancto)).filter(Boolean);
  if (fecham.length === 1) {
    const sel = deMovs(fecham[0]);
    return { movs: sel, conf: 'media', nivel: 2, como: `${sel.length} lancamentos de ${(sel[0].contraparte || 'mesmo fornecedor').slice(0, 50)} somam o valor do banco` };
  }
  if ((candP || []).some(t => !t.usado && Math.abs(t.saldo - l.vl) < 0.005)) return null;   // ha titulo em aberto do valor: o passo 5 decide
  const dia = pool.filter(m => m.data === l.data).sort((a, b) => b.vl - a.vl).slice(0, 80);
  const c = dia.length >= 2 ? combinacoes(dia, l.vl, 4, 2) : [];
  if (c.length === 1 && c[0] && c[0].length >= 2) {
    const sel = deMovs(c[0]);
    return { movs: sel, conf: 'baixa', nivel: 3, como: `${sel.length} lancamentos do mesmo dia somam o valor do banco (combinacao unica, confira os fornecedores)` };
  }
  return null;
}
async function clientePorOperacao(movs) {
  for (let i = 0; i < movs.length; i += 300) {
    const lote = movs.slice(i, i + 300);
    const rows = await megaQuery(`
      SELECT M.MOV_IN_NUMLANCTO L, MAX(O.AGN_IN_CODIGO) A, MAX(SUBSTR(AG.AGN_ST_NOME,1,60)) N
        FROM MEGA.FIN_MOVIMENTO M, MEGA.FIN_MOVIMENTO O, MEGA.GLO_AGENTES AG
       WHERE M.MOV_TAB_IN_CODIGO = 352 AND M.MOV_IN_NUMLANCTO IN (${lote.map(m => num(m.lancto)).join(',')})
         AND O.ORG_IN_CODIGO = M.ORG_IN_CODIGO AND O.MOV_TAB_IN_CODIGO = 352 AND O.ACAOM_IN_SEQUENCIA = M.ACAOM_IN_SEQUENCIA AND O.MOV_IN_NUMLANCTO <> M.MOV_IN_NUMLANCTO
         AND O.AGN_TAU_ST_CODIGO <> 'N' AND AG.AGN_TAB_IN_CODIGO = O.AGN_TAB_IN_CODIGO AND AG.AGN_PAD_IN_CODIGO = O.AGN_PAD_IN_CODIGO AND AG.AGN_IN_CODIGO = O.AGN_IN_CODIGO
       GROUP BY M.MOV_IN_NUMLANCTO HAVING COUNT(DISTINCT O.AGN_IN_CODIGO) = 1`);
    for (const r of rows) { const m = lote.find(x => x.lancto === num(r.L)); if (m) { m.cp_agn = num(r.A); m.contraparte = (r.N || '').trim(); } }
  }
}

// [04/12/2026] CONTA DE LOJA - "LANCAR DIFERENCA DESCONTO" (sql/62): a baixa automatica do varejo baixa o que o cliente pagou e o resto (ate 0,99)
// fica aberto numa parcela da MESMA nota (NFCER 37475/002 0,80). Para cada lancamento de entrada da conta: parcelas da mesma nota (acao de
// emissao, agente, tipo e documento do titulo baixado) com saldo > 0 e <= 0,99. Medido: 300 lancamentos da 21725 em ~0,4 s.
async function restosPorOperacao(movs) {
  for (let i = 0; i < movs.length; i += 300) {
    const lote = movs.slice(i, i + 300);
    const rows = await megaQuery(`
      SELECT DISTINCT M.MOV_IN_NUMLANCTO L, T2.MOV_SEQ_IN_CODIGO S2, T2.MOV_IN_NUMLANCTO L2, T2.TPD_ST_CODIGO TPD, T2.MOV_ST_DOCUMENTO D, T2.MOV_ST_PARCELA P, T2.MOV_RE_SALDOCPACRE SD
        FROM MEGA.FIN_MOVIMENTO M
        JOIN MEGA.FIN_MOVIMENTO O ON O.ORG_IN_CODIGO = M.ORG_IN_CODIGO AND O.MOV_TAB_IN_CODIGO = 352 AND O.ACAOM_IN_SEQUENCIA = M.ACAOM_IN_SEQUENCIA AND O.AGN_TAU_ST_CODIGO = 'C'
        JOIN MEGA.FIN_REFERENCIAFIN R ON R.ORG_IN_CODIGO = O.ORG_IN_CODIGO AND R.MOV_TAB_IN_CODIGO = 352 AND R.MOV_SEQ_IN_CODIGO = O.MOV_SEQ_IN_CODIGO AND R.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO
        JOIN MEGA.FIN_MOVIMENTO T ON T.ORG_IN_CODIGO = R.REF_ORG_IN_CODIGO AND T.MOV_TAB_IN_CODIGO = R.REF_MOV_TAB_IN_CODIGO AND T.MOV_SEQ_IN_CODIGO = R.REF_MOV_SEQ_IN_CODIGO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
                               AND T.AGN_TAU_ST_CODIGO = 'C' AND T.ACAOM_IN_SEQUENCIA <> M.ACAOM_IN_SEQUENCIA
        JOIN MEGA.FIN_MOVIMENTO T2 ON T2.ORG_IN_CODIGO = T.ORG_IN_CODIGO AND T2.MOV_TAB_IN_CODIGO = 352 AND T2.ACAOM_IN_SEQUENCIA = T.ACAOM_IN_SEQUENCIA AND T2.AGN_IN_CODIGO = T.AGN_IN_CODIGO
                               AND T2.TPD_ST_CODIGO = T.TPD_ST_CODIGO AND T2.MOV_ST_DOCUMENTO = T.MOV_ST_DOCUMENTO
       WHERE M.MOV_TAB_IN_CODIGO = 352 AND M.MOV_IN_NUMLANCTO IN (${lote.map(m => num(m.lancto)).join(',')})
         AND NVL(T2.MOV_BO_SALDOZERADO, 'N') = 'N' AND T2.MOV_RE_SALDOCPACRE > 0 AND T2.MOV_RE_SALDOCPACRE <= 0.99 AND NVL(T2.MOV_CH_SITUACAO, 'N') <> 'C' AND NVL(T2.MOV_BO_PREVISAO, 'N') = 'N'
         AND EXISTS (SELECT 1 FROM MEGA.FIN_CONTASRECEBER C WHERE C.ORG_IN_CODIGO = T2.ORG_IN_CODIGO AND C.MOV_TAB_IN_CODIGO = 352 AND C.MOV_SEQ_IN_CODIGO = T2.MOV_SEQ_IN_CODIGO AND C.MOV_IN_NUMLANCTO = T2.MOV_IN_NUMLANCTO)`);
    for (const r of rows) { const m = lote.find(x => x.lancto === num(r.L)); if (m) (m.restos ||= []).push({ seq: num(r.S2), lancto: num(r.L2), tpd: r.TPD || '', doc: r.D || '', parcela: r.P || '', saldo: r2(r.SD) }); }
  }
}

// [29/10/2026] COBRANCA DO DIA (Alexandre: conciliar sozinho o que o retorno ja baixou; o retorno segue no Mega, processado pela JOELMA).
// O retorno gera 1 baixa 706/COB por titulo na data do credito; o banco credita a soma em 1 ou 2 linhas de cobranca (14424/1002 "MOV TIT COB"
// tpd COB; 1003 "LIQUIDACAO DE COBRANCA" COB ou, ate 13/10, AVCRED "COB") e o boleto hibrido pago por QR Code vem a parte como "PIX QRS".
// Medido nas 88 conciliacoes do financeiro desde 01/09 (mm44c_96): sempre linhas e baixas do MESMO dia, soma exata.
// Regra (tudo ou nada): por dia, TODAS as linhas de cobranca + o UNICO subconjunto de PIX QRS cuja soma = TODAS as baixas COB abertas do dia.
const linhaCob = l => l.nat === 'C' && (l.tpd === 'COB' || (l.tpd === 'AVCRED' && /\bCOB/i.test(l.hist)));
const linhaQrs = l => l.nat === 'C' && !linhaCob(l) && /\bPIX QRS\b/i.test(l.hist);
const baixaCob = m => m.nat === 'D' && m.acao === 706 && m.tpd === 'COB';
const cents = arr => arr.reduce((s, x) => s + Math.round(x.vl * 100), 0);
export function lotesCobranca(linhas, movs) {
  const saida = [];
  for (const dia of [...new Set(linhas.filter(l => linhaCob(l) || linhaQrs(l)).map(l => l.data))].sort()) {
    const cob = linhas.filter(l => !l.casada && l.data === dia && linhaCob(l)), qrs = linhas.filter(l => !l.casada && l.data === dia && linhaQrs(l));
    const bx = movs.filter(m => !m.usado && m.data === dia && baixaCob(m));
    const alvo = cents(bx) - cents(cob);
    if (!bx.length || alvo < 0 || qrs.length > 12) continue;
    const fecham = [];
    for (let k = 0; k < (1 << qrs.length) && fecham.length < 2; k++) if (cents(qrs.filter((_, i) => k & (1 << i))) === alvo) fecham.push(k);
    if (fecham.length !== 1) continue;   // nenhum ou mais de um jeito de fechar: fica para a tela
    const ls = [...cob, ...qrs.filter((_, i) => fecham[0] & (1 << i))];
    if (ls.length) saida.push({ dia, linhas: ls, movs: bx, qrs: ls.length - cob.length });
  }
  return saida;
}
// so as baixas COB abertas (robo da cobranca: sem as subconsultas de contraparte do movsPendentes)
async function baixasCobAbertas(agn, ini, fim) {
  const rows = await megaQuery(`SELECT M.ORG_IN_CODIGO ORG, M.MOV_SEQ_IN_CODIGO SEQ, M.MOV_IN_NUMLANCTO LANC, TO_CHAR(M.MOV_DT_DATADOCTO,'YYYY-MM-DD') DT, M.MOV_CH_NATUREZA NAT, M.MOV_RE_VALOR VL, M.TPD_ST_CODIGO TPD, M.ACAO_IN_CODIGO ACAO
      FROM MEGA.FIN_MOVIMENTO M
     WHERE M.AGN_IN_CODIGO = ${num(agn)} AND M.AGN_TAU_ST_CODIGO = 'N' AND M.MOV_TAB_IN_CODIGO = 352 AND NVL(M.MOV_CH_CONCILIADO,'N') = 'N' AND M.CON_IN_SEQUENCIAL IS NULL
       AND NVL(M.MOV_CH_SITUACAO,'A') <> 'C' AND NVL(M.MOV_BO_PREVISAO,'N') = 'N' AND M.ACAO_IN_CODIGO = 706 AND M.TPD_ST_CODIGO = 'COB' AND M.MOV_DT_DATADOCTO BETWEEN ${dt(ini)} AND ${dt(fim)}`);
  return rows.map(r => ({ org: num(r.ORG), seq: num(r.SEQ), lancto: num(r.LANC), data: r.DT, nat: r.NAT, vl: r2(r.VL), tpd: r.TPD || '', acao: num(r.ACAO), usado: false }));
}

// [26/10/2026] NIVEIS DE CORRESPONDENCIA banco x lancamento ja existente no Mega (Gestor_Financeiro_Conciliacao_Bancaria_Importacao.md §2.2).
// Pares de tipo MEDIDOS nas conciliacoes 1x1 reais de 180 dias (tipo do banco -> tipos do Mega que o financeiro casou).
const TPD_COMPAT = {
  D: { AVDEB: ['PGTOM', 'TRANSFD', 'DINCP'], PGTO: ['PGTOM', 'TRANSFD'], TARBANC: ['PGTOM'], IR: ['PGTOM'], IOF: ['PGTOM'], DOCTEDP: ['PGTOM', 'DOCTEDP', 'TRANSFD'],
       TRANSFD: ['TRANSFD'], CHP: ['CHP'], PIX: ['PGTOM', 'PIX'] },
  C: { DOCTEDR: ['PIX', 'ADCLI', 'TRANSFC', 'DEPR', 'DEBITO'], PIX: ['PIX', 'ADCLI', 'DEPR'], AVCRED: ['DEPR', 'ADCLI', 'TRANSFC', 'CARDEB', 'PIX', 'COB', 'DINCR', 'AVCRED'],
       COB: ['COB'], TRANSFC: ['TRANSFC'], REND2: ['REND2'], DEPR: ['DEPR', 'ADCLI'], CHRD: ['CHRD'] },
};
export const tpdCompativel = (natBanco, tpdBanco, tpdMega) => (TPD_COMPAT[natBanco]?.[tpdBanco] || []).includes(tpdMega);
const docIgual = (a, b) => { const x = String(a || '').replace(/\D/g, '').replace(/^0+/, ''), y = String(b || '').replace(/\D/g, '').replace(/^0+/, ''); return x.length >= 3 && x === y; };
// nivel 1 = mesma data + unico nos dois sentidos + tipo compativel + identidade; 2 = unico + compativel + (mesma data ou ate CB_DIAS_FORTE com identidade);
// 3 = qualquer outro par de mesmo valor dentro da janela (ambiguo, data longe ou tipo fora da matriz) -> o usuario escolhe
export function nivelDoPar(l, m, unico, diasForte) {
  const d = Math.abs(dias(m.data, l.data));
  const compat = tpdCompativel(l.nat, l.tpd, m.tpd);
  const ident = nomeConfere(l.hist, m.contraparte) || docIgual(l.doc, m.doc);
  if (unico && compat && d === 0 && ident) return { nivel: 1, ident, compat, d };
  if (unico && compat && (d === 0 || (d <= diasForte && ident))) return { nivel: 2, ident, compat, d };
  return { nivel: 3, ident, compat, d };
}

// [27/11/2026] dias uteis (calendario de feriados do Mega, F_PROXDIAUTIL da filial; fim de semana e feriado nao contam) entre ini e fim.
// Conta de loja: o caixa fecha e o motorista que volta depois do expediente so entra no financeiro no dia util seguinte (ou o inverso).
async function diasUteis(ini, fim, fil) {
  const n = Math.max(1, dias(fim, ini) + 1);
  const rows = await megaQuery(`SELECT TO_CHAR(D,'YYYY-MM-DD') D FROM (SELECT DATE '${ini}' + LEVEL - 1 D FROM DUAL CONNECT BY LEVEL <= ${n})
    WHERE MEGA.F_PROXDIAUTIL(D, 1, ${Number(fil) || 200}) = D`);
  return new Set(rows.map(r => r.D));
}
// diferenca em dias uteis: quantos dias uteis ha em (menor, maior]. Mega sex x banco seg = 1; feriado no meio nao conta.
export const difUteis = (a, b, uteis) => {
  const [x, y] = a <= b ? [a, b] : [b, a];
  let n = 0;
  for (let d = addDias(x, 1); d <= y; d = addDias(d, 1)) if (uteis.has(d)) n++;
  return n;
};

async function deparas() {
  const rows = await megaQuery(`SELECT DEP_IN_CODIGO ID, BAN_IN_NUMERO BCO, CTA_AGN_IN_CODIGO CTA, TPD_ST_CODIGO TPD, DEP_ST_HIST_LIKE HL, DEP_CH_NATUREZA NAT, ACAO_IN_CODIGO ACAO, AGN_IN_CODIGO AGN,
      TPD_FIN_ST_CODIGO TPDF, CLA_IDE_ST_CODIGO CIDE, CLA_IN_REDUZIDO CLA, CCF_IDE_ST_CODIGO KIDE, CCF_IN_REDUZIDO CCF, PRO_IDE_ST_CODIGO PIDE, PRO_IN_REDUZIDO PRO, DEP_ST_HISTORICO HIST,
      DEP_CH_AUTO AUTO, DEP_RE_TETO TETO, DEP_CH_ATIVO ATIVO, NVL(DEP_CH_MODO,'A') MODO, TPD_TIT_ST_CODIGO TPDT, ACAO_TIT_IN_CODIGO ACAOT, TO_CHAR(DEP_DT_ALTERACAO,'YYYY-MM-DD HH24:MI') EM, DEP_ST_USU USU,
      (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,50) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = D.AGN_IN_CODIGO) AGN_NOME
    FROM MEGA.CCS_TB_GFIN_BXC_DEPARA D ORDER BY D.DEP_CH_ATIVO DESC, D.TPD_ST_CODIGO, D.DEP_IN_CODIGO`);
  return rows.map(r => ({ id: num(r.ID), banco: num(r.BCO) || null, conta: num(r.CTA) || null, tpd: r.TPD, hist_like: r.HL || '', natureza: r.NAT, acao: num(r.ACAO), agn_id: num(r.AGN) || null, agn_nome: r.AGN_NOME || '',
    tpd_fin: r.TPDF || '', cla_ide: r.CIDE || '1', classe: r.CLA ? num(r.CLA) : null, ccf_ide: r.KIDE || '1', ccusto: r.CCF ? num(r.CCF) : null, pro_ide: r.PIDE || '9', projeto: r.PRO ? num(r.PRO) : null,
    historico: r.HIST || '', auto: r.AUTO === 'S', teto: num(r.TETO) || null, ativo: r.ATIVO === 'S', modo: r.MODO || 'A', tpd_tit: r.TPDT || 'DESDIVS', acao_tit: num(r.ACAOT) || 503, alterado_em: r.EM || '', alterado_por: r.USU || '',
    // apelidos usados pela tela de configuracao e pelo cartao do item
    agente: num(r.AGN) || null, classe_ide: r.CIDE || '1', ccusto_ide: r.KIDE || '1', descricao: r.HIST || `${r.TPD} ${r.NAT === 'D' ? 'saida' : 'entrada'} (acao ${r.ACAO})` }));
}

async function titulosCandidatos(tipo, orgs, ini, fim, P, forma) {
  if (!orgs.length) return [];
  const vencIni = addDias(ini, -P.titAntes), vencFim = addDias(fim, P.titDepois);
  const sql = tipo === 'P' ? `
    SELECT P.ORG_IN_CODIGO ORG, P.MOV_SEQ_IN_CODIGO SEQ, P.MOV_IN_NUMLANCTO LANC, P.AGN_IN_CODIGO AGN, SUBSTR(A.AGN_ST_NOME,1,60) NOME, SUBSTR(NVL(A.AGN_ST_FANTASIA,''),1,60) FANT,
           P.MOV_ST_DOCUMENTO DOC, P.MOV_ST_PARCELA PARC, P.TPD_ST_CODIGO TPD, P.FIL_IN_CODIGO FIL, TO_CHAR(NVL(P.MOV_DT_PRORROGADO,P.MOV_DT_VENCTO),'YYYY-MM-DD') VENC,
           P.SALDO_EM_ABERTO SALDO, P.MOV_RE_VALOR VALOR, NVL(C.CPA_RE_PERCJUROSEFET,0) PJUR, NVL(C.CPA_RE_PERCMULTAEFET,0) PMUL, NVL(C.CPA_RE_PERCDESCEFET,0) PDESC,
           TO_CHAR(C.CPA_DT_DTBASEDESC,'YYYY-MM-DD') DTDESC, NVL(C.CPA_RE_VRDESCCONDEFET,0) VDESC, C.CPA_IN_AP AP, '' NOSSONUM, '' FORMA
      FROM MEGA.FIN_VW_CONTASPAGAR P, MEGA.FIN_CONTASPAGAR C, MEGA.GLO_AGENTES A
     WHERE P.ORG_IN_CODIGO IN (${orgs.join(',')}) AND NVL(P.MOV_CH_SITUACAO,'A') <> 'C' AND P.TPD_ST_CODIGO <> 'PREVPDC' AND NVL(P.MOV_BO_PREVISAO,'N') = 'N'
       AND P.SALDO_EM_ABERTO > 0 AND NVL(P.MOV_BO_APROVADOADM,'N') = 'S' AND NVL(P.MOV_ST_HBKSTATUS,'NO') = 'NO'
       AND NVL(P.MOV_DT_PRORROGADO,P.MOV_DT_VENCTO) BETWEEN ${dt(vencIni)} AND ${dt(vencFim)}
       AND C.ORG_IN_CODIGO = P.ORG_IN_CODIGO AND C.MOV_TAB_IN_CODIGO = P.MOV_TAB_IN_CODIGO AND C.MOV_SEQ_IN_CODIGO = P.MOV_SEQ_IN_CODIGO AND C.MOV_IN_NUMLANCTO = P.MOV_IN_NUMLANCTO
       AND A.AGN_TAB_IN_CODIGO = P.AGN_TAB_IN_CODIGO AND A.AGN_PAD_IN_CODIGO = P.AGN_PAD_IN_CODIGO AND A.AGN_IN_CODIGO = P.AGN_IN_CODIGO` : `
    SELECT P.ORG_IN_CODIGO ORG, P.MOV_SEQ_IN_CODIGO SEQ, P.MOV_IN_NUMLANCTO LANC, P.AGN_IN_CODIGO AGN, SUBSTR(A.AGN_ST_NOME,1,60) NOME, SUBSTR(NVL(A.AGN_ST_FANTASIA,''),1,60) FANT,
           P.MOV_ST_DOCUMENTO DOC, P.MOV_ST_PARCELA PARC, P.TPD_ST_CODIGO TPD, P.FIL_IN_CODIGO FIL, TO_CHAR(NVL(P.MOV_DT_PRORROGADO,P.MOV_DT_VENCTO),'YYYY-MM-DD') VENC,
           P.SALDO_EM_ABERTO SALDO, P.MOV_RE_VALOR VALOR, NVL(P.CRE_RE_PERCJUROSEFET,0) PJUR, NVL(P.CRE_RE_PERCMULTAEFET,0) PMUL, NVL(P.CRE_RE_PERCDESCEFET,0) PDESC,
           TO_CHAR(P.CRE_DT_DTBASEDESC,'YYYY-MM-DD') DTDESC, NVL(P.CRE_RE_VRDESCCONDEFET,0) VDESC, NULL AP, NVL(P.CRE_ST_NOSSONUMBANC,'') NOSSONUM, SUBSTR(NVL(P.HCOB_ST_DESCRICAO,''),1,40) FORMA
      FROM MEGA.FIN_VW_CONTASRECEBER P, MEGA.GLO_AGENTES A
     WHERE P.ORG_IN_CODIGO IN (${orgs.join(',')}) AND NVL(P.MOV_CH_SITUACAO,'A') <> 'C' AND P.TPD_ST_CODIGO <> 'PDV' AND NVL(P.MOV_BO_PREVISAO,'N') = 'N' AND P.SALDO_EM_ABERTO > 0
       AND NVL(P.MOV_DT_PRORROGADO,P.MOV_DT_VENCTO) BETWEEN ${dt(vencIni)} AND ${dt(vencFim)}
       ${forma ? `AND UPPER(NVL(P.HCOB_ST_DESCRICAO,'(SEM FORMA)')) LIKE '%${ascii(forma, 40).toUpperCase()}%'` : ''}
       AND A.AGN_TAB_IN_CODIGO = P.AGN_TAB_IN_CODIGO AND A.AGN_PAD_IN_CODIGO = P.AGN_PAD_IN_CODIGO AND A.AGN_IN_CODIGO = P.AGN_IN_CODIGO`;
  const rows = await megaQuery(sql);
  return rows.map(r => ({ id: `${r.ORG}.${r.SEQ}.${r.LANC}`, org: num(r.ORG), seq: num(r.SEQ), lancto: num(r.LANC), agn_id: num(r.AGN), agn_nome: r.NOME || '', fantasia: r.FANT || '',
    doc: r.DOC || '', parcela: r.PARC || '', tpd: r.TPD || '', forma: r.FORMA || '', fil_id: num(r.FIL), venc: r.VENC, saldo: r2(r.SALDO), valor_titulo: r2(r.VALOR),
    pjur: num(r.PJUR), pmul: num(r.PMUL), pdesc: num(r.PDESC), dtdesc: r.DTDESC || null, vdesc: num(r.VDESC), ap: r.AP ? num(r.AP) : null, nossonum: r.NOSSONUM || '', usado: false }));
}

// TPD do movimento financeiro: os que o Mega usa na baixa manual (pagar: PGTOM/PIX/DOCTEDP/CHP; receber: DEPR/PIX/DOCTEDR/COB/CHP);
// o resto do extrato (AVDEB "lancamento avisado", PGTO, DEPP...) vira PGTOM ou DEPR.
const TPD_FIN_OK = { D: new Set(['PGTOM', 'PIX', 'DOCTEDP', 'CHP']), C: new Set(['DEPR', 'PIX', 'DOCTEDR', 'COB', 'CHP']) };
const tpdFinDe = linha => { const t = TPD_FIN_MAP[linha.tpd] || linha.tpd; return TPD_FIN_OK[linha.nat]?.has(t) ? t : (linha.nat === 'D' ? 'PGTOM' : 'DEPR'); };
const docFinDe = linha => { const d = String(linha.doc || '').replace(/^0+/, '').trim(); return ascii(d && !/^0*$/.test(d) ? d : `EXT${linha.cba}`, 30); };
const tituloSaida = (t, enc, dif) => ({ id: t.id, org: t.org, seq: t.seq, lancto: t.lancto, agn_id: t.agn_id, agn_nome: t.agn_nome, fantasia: t.fantasia, doc: t.doc, parcela: t.parcela, tpd: t.tpd, forma: t.forma,
  fil_id: t.fil_id, venc: t.venc, saldo: t.saldo, valor_titulo: t.valor_titulo, ap: t.ap, pjur: t.pjur, pmul: t.pmul, pdesc: t.pdesc, dtdesc: t.dtdesc,
  valor: enc.valor, juros: enc.juros, multa: enc.multa, desconto: enc.desconto, atraso: enc.atraso ?? 0, dif_dias: dif, calc: { juros: enc.juros, multa: enc.multa, desconto: enc.desconto }, pedido: null });

// [25/10/2026] pedidos de liberacao de encargos pendentes (P) ou liberados (L) dos titulos: a tela mostra o estado e manda o ped_id
async function anexarPedidos(todosTit) {
  if (!todosTit.length) return;
  const lancs = [...new Set(todosTit.map(t => t.lancto))];
  const peds = [];
  for (let k = 0; k < lancs.length; k += 500) {
    peds.push(...await megaQuery(`SELECT PED_IN_CODIGO ID, ORG_IN_CODIGO ORG, MOV_SEQ_IN_CODIGO SEQ, MOV_IN_NUMLANCTO LANC, PED_CH_STATUS ST, PED_RE_JUROS_PED J, PED_RE_MULTA_PED M, PED_RE_DESC_PED D, PED_ST_MOTIVO MOT
      FROM MEGA.CCS_TB_GFIN_BXC_PEDIDO WHERE PED_CH_STATUS IN ('P','L') AND MOV_IN_NUMLANCTO IN (${lancs.slice(k, k + 500).join(',')}) ORDER BY PED_IN_CODIGO`));
  }
  for (const p of peds) for (const t of todosTit) {
    if (t.lancto === num(p.LANC) && t.seq === num(p.SEQ) && t.org === num(p.ORG)) t.pedido = { id: num(p.ID), status: p.ST, juros: r2(p.J), multa: r2(p.M), desconto: r2(p.D), motivo: p.MOT || '' };
  }
}

// [28/10/2026] BUSCA MANUAL no contas a pagar/receber (pedido do Alexandre: "abra uma caixa permitindo filtrar por data, nome e valor"), para
// linha que o motor nao casa (banco agrupa titulos, nome diferente). So leitura. Pagar: nao aprovado ou em remessa eletronica volta com
// `bloqueio` (a tela mostra e nao deixa marcar; a CCS_P_GFIN_BXC_X recusa do mesmo jeito). Nome sem acento: TRANSLATE com UNISTR (SOAP so ASCII).
const SEM_ACENTO = c => `TRANSLATE(UPPER(${c}), UNISTR('\\00C1\\00C0\\00C2\\00C3\\00C4\\00C9\\00C8\\00CA\\00CB\\00CD\\00CC\\00CE\\00CF\\00D3\\00D2\\00D4\\00D5\\00D6\\00DA\\00D9\\00DB\\00DC\\00C7'), 'AAAAAEEEEIIIIOOOOOUUUUC')`;
export async function buscarTitulos(f) {
  const pagar = f.tipo === 'P';
  const V = pagar ? 'MEGA.FIN_VW_CONTASPAGAR' : 'MEGA.FIN_VW_CONTASRECEBER';
  const w = [`P.ORG_IN_CODIGO = ${num(f.org)}`, `NVL(P.MOV_CH_SITUACAO,'A') <> 'C'`, `NVL(P.MOV_BO_PREVISAO,'N') = 'N'`, `P.SALDO_EM_ABERTO > 0`, `P.TPD_ST_CODIGO <> '${pagar ? 'PREVPDC' : 'PDV'}'`];
  if (f.lanctos?.length) w.push(`P.MOV_IN_NUMLANCTO IN (${f.lanctos.map(num).join(',')})`);
  else {
    w.push(`NVL(P.MOV_DT_PRORROGADO,P.MOV_DT_VENCTO) BETWEEN ${dt(f.venc_ini)} AND ${dt(f.venc_fim)}`);
    const nome = ascii(f.nome, 60).toUpperCase(), digitos = String(f.nome || '').replace(/\D/g, '');
    if (nome) w.push(`(${SEM_ACENTO('A.AGN_ST_NOME')} LIKE '%${nome}%' OR ${SEM_ACENTO('A.AGN_ST_FANTASIA')} LIKE '%${nome}%'${digitos.length >= 5 ? ` OR REGEXP_REPLACE(A.AGN_ST_CGC,'[^0-9]','') LIKE '%${digitos}%'` : ''})`);
    if (f.doc) w.push(`UPPER(P.MOV_ST_DOCUMENTO) LIKE '%${ascii(f.doc, 30).toUpperCase()}%'`);
    if (f.fil) w.push(`P.FIL_IN_CODIGO = ${num(f.fil)}`);   // [03/11/2026] a mesma conta atende varias filiais da org: o usuario escolhe a do titulo
    if (f.vmin != null) w.push(`P.SALDO_EM_ABERTO >= ${r2(f.vmin)}`);
    if (f.vmax != null) w.push(`P.SALDO_EM_ABERTO <= ${r2(f.vmax)}`);
  }
  const rows = await megaQuery(`SELECT * FROM (
    SELECT P.ORG_IN_CODIGO ORG, P.MOV_SEQ_IN_CODIGO SEQ, P.MOV_IN_NUMLANCTO LANC, P.AGN_IN_CODIGO AGN, SUBSTR(A.AGN_ST_NOME,1,60) NOME, SUBSTR(NVL(A.AGN_ST_FANTASIA,''),1,60) FANT, A.AGN_ST_CGC CGC,
           P.MOV_ST_DOCUMENTO DOC, P.MOV_ST_PARCELA PARC, P.TPD_ST_CODIGO TPD, P.FIL_IN_CODIGO FIL, TO_CHAR(NVL(P.MOV_DT_PRORROGADO,P.MOV_DT_VENCTO),'YYYY-MM-DD') VENC,
           P.SALDO_EM_ABERTO SALDO, P.MOV_RE_VALOR VALOR, ${pagar ? `NVL(P.MOV_BO_APROVADOADM,'N') APROV, NVL(P.MOV_ST_HBKSTATUS,'NO') HBK` : `'S' APROV, 'NO' HBK`}
      FROM ${V} P, MEGA.GLO_AGENTES A
     WHERE ${w.join(' AND ')}
       AND A.AGN_TAB_IN_CODIGO = P.AGN_TAB_IN_CODIGO AND A.AGN_PAD_IN_CODIGO = P.AGN_PAD_IN_CODIGO AND A.AGN_IN_CODIGO = P.AGN_IN_CODIGO
     ORDER BY NVL(P.MOV_DT_PRORROGADO,P.MOV_DT_VENCTO), A.AGN_ST_NOME, P.MOV_ST_DOCUMENTO, P.MOV_ST_PARCELA) WHERE ROWNUM <= 201`);
  const titulos = rows.slice(0, 200).map(r => ({ id: `${r.ORG}.${r.SEQ}.${r.LANC}`, org: num(r.ORG), seq: num(r.SEQ), lancto: num(r.LANC), agn_id: num(r.AGN), agn_nome: r.NOME || '', fantasia: r.FANT || '', cnpj: r.CGC || '',
    doc: r.DOC || '', parcela: r.PARC || '', tpd: r.TPD || '', fil_id: num(r.FIL), venc: r.VENC, saldo: r2(r.SALDO), valor_titulo: r2(r.VALOR), pedido: null,
    bloqueio: r.APROV !== 'S' ? 'nao aprovado para pagamento' : r.HBK !== 'NO' ? `em remessa eletronica (${r.HBK}): a baixa vem pelo retorno` : '' }));
  await anexarPedidos(titulos);
  return { titulos, mais: rows.length > 200 };
}

// [30/11/2026] PARTE B do "so conciliar" (Alexandre): na mesma busca, os lancamentos DESTA conta ja feitos no Mega (baixa 705/706...) e ainda
// NAO conciliados, achados pelo titulo que eles baixaram (nome/fantasia/CNPJ do agente, documento do titulo ou do lancamento, filial do titulo).
// Janela: data do lancamento ate BXC_JANELA_DIAS (minimo 10) da linha. Sem filtro de valor (o ponto e somar varios). So leitura; a tela
// concilia com CCS_P_GFIN_BXC_CONC (mesma rota /bxc/conciliar do passo 3), nunca baixa de novo. FIN_REFERENCIAFIN nos dois papeis (ORI_ e sem
// prefixo), como o subCp: a 705 aponta o titulo pelo ORI_ (medido em 4930531/4930533, GALLOTTI).
export async function buscarBaixados(f) {
  const P = await params();
  const jan = Math.max(P.janela, 10), natMega = f.tipo === 'P' ? 'C' : 'D';
  const nome = ascii(f.nome, 60).toUpperCase(), digitos = String(f.nome || '').replace(/\D/g, ''), doc = ascii(f.doc, 30).toUpperCase();
  const filtroT = [
    nome ? `(${SEM_ACENTO('A.AGN_ST_NOME')} LIKE '%${nome}%' OR ${SEM_ACENTO('A.AGN_ST_FANTASIA')} LIKE '%${nome}%'${digitos.length >= 5 ? ` OR REGEXP_REPLACE(A.AGN_ST_CGC,'[^0-9]','') LIKE '%${digitos}%'` : ''})` : null,
    doc ? `(UPPER(T.MOV_ST_DOCUMENTO) LIKE '%${doc}%' OR UPPER(M.MOV_ST_DOCUMENTO) LIKE '%${doc}%')` : null,
    f.fil ? `T.FIL_IN_CODIGO = ${num(f.fil)}` : null,
  ].filter(Boolean);
  const ref = papel => `
    SELECT M.ORG_IN_CODIGO ORG, M.MOV_SEQ_IN_CODIGO SEQ, M.MOV_IN_NUMLANCTO LANC, T.MOV_IN_NUMLANCTO TLANC, T.MOV_ST_DOCUMENTO TDOC, T.MOV_ST_PARCELA TPARC, T.FIL_IN_CODIGO TFIL,
           T.AGN_IN_CODIGO TAGN, SUBSTR(A.AGN_ST_NOME,1,60) TNOME
      FROM MEGA.FIN_MOVIMENTO M, MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO T, MEGA.GLO_AGENTES A
     WHERE M.AGN_IN_CODIGO = ${num(f.conta)} AND M.AGN_TAU_ST_CODIGO = 'N' AND M.MOV_TAB_IN_CODIGO = 352 AND M.ORG_IN_CODIGO = ${num(f.org)}
       AND NVL(M.MOV_CH_CONCILIADO,'N') = 'N' AND M.CON_IN_SEQUENCIAL IS NULL AND NVL(M.MOV_CH_SITUACAO,'A') <> 'C' AND NVL(M.MOV_BO_PREVISAO,'N') = 'N'
       AND M.MOV_CH_NATUREZA = '${natMega}' AND M.MOV_DT_DATADOCTO BETWEEN ${dt(addDias(f.data, -jan))} AND ${dt(addDias(f.data, jan))}
       AND R.${papel}ORG_TAB_IN_CODIGO = M.ORG_TAB_IN_CODIGO AND R.${papel}ORG_PAD_IN_CODIGO = M.ORG_PAD_IN_CODIGO AND R.${papel}ORG_IN_CODIGO = M.ORG_IN_CODIGO
       AND R.${papel}ORG_TAU_ST_CODIGO = M.ORG_TAU_ST_CODIGO AND R.${papel}MOV_TAB_IN_CODIGO = M.MOV_TAB_IN_CODIGO AND R.${papel}MOV_SEQ_IN_CODIGO = M.MOV_SEQ_IN_CODIGO
       AND R.${papel}MOV_IN_NUMLANCTO = M.MOV_IN_NUMLANCTO
       AND T.ORG_TAB_IN_CODIGO = R.REF_ORG_TAB_IN_CODIGO AND T.ORG_PAD_IN_CODIGO = R.REF_ORG_PAD_IN_CODIGO AND T.ORG_IN_CODIGO = R.REF_ORG_IN_CODIGO
       AND T.ORG_TAU_ST_CODIGO = R.REF_ORG_TAU_ST_CODIGO AND T.MOV_TAB_IN_CODIGO = R.REF_MOV_TAB_IN_CODIGO AND T.MOV_SEQ_IN_CODIGO = R.REF_MOV_SEQ_IN_CODIGO
       AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
       AND A.AGN_TAB_IN_CODIGO = T.AGN_TAB_IN_CODIGO AND A.AGN_PAD_IN_CODIGO = T.AGN_PAD_IN_CODIGO AND A.AGN_IN_CODIGO = T.AGN_IN_CODIGO
       ${filtroT.length ? 'AND ' + filtroT.join(' AND ') : ''}`;
  const refs = await megaQuery(`SELECT * FROM (${ref('ORI_')} UNION ${ref('')}) WHERE ROWNUM <= 400`);
  if (!refs.length) return [];
  const chaves = [...new Set(refs.map(r => `${num(r.ORG)}.${num(r.SEQ)}.${num(r.LANC)}`))].slice(0, 100);
  const movs = await megaQuery(`
    SELECT M.ORG_IN_CODIGO ORG, M.MOV_SEQ_IN_CODIGO SEQ, M.MOV_IN_NUMLANCTO LANC, TO_CHAR(M.MOV_DT_DATADOCTO,'YYYY-MM-DD') DT, M.MOV_RE_VALOR VL, M.TPD_ST_CODIGO TPD,
           M.MOV_ST_DOCUMENTO DOC, M.ACAO_IN_CODIGO ACAO, SUBSTR(NVL(M.MOV_ST_COMPLHIST,''),1,100) HIST
      FROM MEGA.FIN_MOVIMENTO M
     WHERE M.MOV_TAB_IN_CODIGO = 352 AND M.ORG_IN_CODIGO = ${num(f.org)} AND M.MOV_IN_NUMLANCTO IN (${chaves.map(k => num(k.split('.')[2])).join(',')})`);
  return movs.filter(m => chaves.includes(`${num(m.ORG)}.${num(m.SEQ)}.${num(m.LANC)}`)).map(m => {
    const ts = refs.filter(r => num(r.ORG) === num(m.ORG) && num(r.SEQ) === num(m.SEQ) && num(r.LANC) === num(m.LANC));
    const tits = [...new Map(ts.map(r => [num(r.TLANC), { lancto: num(r.TLANC), doc: r.TDOC || '', parcela: r.TPARC || '', fil_id: num(r.TFIL), agn_id: num(r.TAGN), agn_nome: (r.TNOME || '').trim() }])).values()];
    return { org: num(m.ORG), seq: num(m.SEQ), lancto: num(m.LANC), data: m.DT, vl: r2(m.VL), tpd: m.TPD || '', doc: m.DOC || '', acao: num(m.ACAO), hist: m.HIST || '',
      contraparte: tits[0]?.agn_nome || '', titulos: tits };
  }).sort((a, b) => a.data.localeCompare(b.data) || a.contraparte.localeCompare(b.contraparte) || b.vl - a.vl);
}

// [28/10/2026] OUTRA PONTA DO DINHEIRO NO GRUPO (Alexandre: adiantamento de cliente, adiantamento a fornecedor e transferencia entre contas).
// O extrato nao traz o CNPJ de quem pagou, mas as empresas do grupo estao no mesmo Mega: a outra ponta e a linha de natureza oposta, mesmo valor,
// ate 1 dia, em OUTRA conta; a empresa (FIL) dona dela da a raiz do CNPJ. Pareamento 1x1 entre todas as contas por pontos: nome da empresa de
// um lado no historico do outro (4 cada sentido) + mesma data (2) + as duas no mesmo estado, abertas ou conciliadas (1). Sem nome, so vale par do mesmo dia e >= 1.000. Empate no topo = ambiguo.
const semAcento = s => String(s || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const chaveNome = h => {
  const ws = semAcento(h).replace(/([A-Z])\d[\d\/.\-]*/g, '$1 ').replace(/\b(PIX|TRANSF|TRANSFERENCIA|ENVIADO|RECEBIDO|SISPAG|TED|DOC|TEF|DEP|DEPOSITO|PAGTO|PGTO|PAGAMENTO|CC|CONTA|CRED|DEB|AG|BOLETO|PAGO)\b/g, ' ')
    .split(/[^A-Z]+/).filter(Boolean);
  const k = ws[0]?.length >= 3 ? ws[0] : ws.slice(0, 2).join(' ');
  return k.length >= 3 ? k : null;
};
const nomeDaEmpresa = (hist, nome) => { const k = chaveNome(hist); return !!k && semAcento(nome).startsWith(k); };
const raizCnpj = c => String(c || '').replace(/\D/g, '').slice(0, 8) || null;
export async function outrasPontas(agn, ini, fim) {
  const rows = await megaQuery(`
    SELECT B.CBA_IN_SEQUENCIA CBA, B.AGN_IN_CODIGO CTA, B.ORG_IN_CODIGO ORG, B.FIL_IN_CODIGO FIL, TO_CHAR(B.CBA_DT_DATA,'YYYY-MM-DD') DT, B.CBA_CH_NATUREZA NAT, B.CBA_RE_VALOR VL,
           SUBSTR(B.CBA_ST_HISTORICO,1,60) HIST, CASE WHEN NVL(B.CBA_CH_STATUS,'N') = 'S' OR B.CON_IN_SEQUENCIAL IS NOT NULL THEN 'S' ELSE 'N' END CONC,
           (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = B.AGN_IN_CODIGO) CTA_NOME,
           (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = B.FIL_IN_CODIGO) FIL_NOME,
           (SELECT MAX(A.AGN_ST_CGC) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = B.FIL_IN_CODIGO) CGC
      FROM MEGA.FIN_CONCILIACAO B
     WHERE B.CBA_DT_DATA BETWEEN ${dt(addDias(ini, -1))} AND ${dt(addDias(fim, 1))}
       AND B.CBA_RE_VALOR IN (SELECT X.CBA_RE_VALOR FROM MEGA.FIN_CONCILIACAO X WHERE X.AGN_IN_CODIGO = ${num(agn)} AND X.CBA_DT_DATA BETWEEN ${dt(ini)} AND ${dt(fim)}
                                 AND NVL(X.CBA_CH_STATUS,'N') <> 'S' AND X.CON_IN_SEQUENCIAL IS NULL AND X.CBA_RE_VALOR >= 100)`);
  const ls = rows.map(r => ({ cba: num(r.CBA), conta: num(r.CTA), org: num(r.ORG), fil: r.FIL ? num(r.FIL) : null, data: r.DT, nat: r.NAT, vl: r2(r.VL), hist: (r.HIST || '').trim(),
    conciliada: r.CONC === 'S', conta_nome: (r.CTA_NOME || '').trim(), fil_nome: (r.FIL_NOME || '').trim(), raiz: raizCnpj(r.CGC) }));
  const pares = [];
  for (const c of ls) if (c.nat === 'C') for (const d of ls) {
    if (d.nat !== 'D' || d.conta === c.conta || Math.abs(d.vl - c.vl) >= 0.005) continue;
    const dd = Math.abs(dias(c.data, d.data)); if (dd > 1) continue;
    const n1 = nomeDaEmpresa(c.hist, d.fil_nome), n2 = nomeDaEmpresa(d.hist, c.fil_nome);
    if (!n1 && !n2 && !(dd === 0 && c.vl >= 1000)) continue;
    pares.push({ c, d, pts: (n1 ? 4 : 0) + (n2 ? 4 : 0) + (dd === 0 ? 2 : 0) + (c.conciliada === d.conciliada ? 1 : 0) });   // mesmo estado: as duas abertas ou as duas ja conciliadas
  }
  const dono = new Map(), travada = new Set();
  for (const pts of [...new Set(pares.map(p => p.pts))].sort((a, b) => b - a)) {
    const nivel = pares.filter(p => p.pts === pts && !dono.has(p.c.cba) && !dono.has(p.d.cba) && !travada.has(p.c.cba) && !travada.has(p.d.cba));
    const qt = new Map(); nivel.forEach(p => [p.c.cba, p.d.cba].forEach(k => qt.set(k, (qt.get(k) || 0) + 1)));
    for (const p of nivel) {
      if (qt.get(p.c.cba) === 1 && qt.get(p.d.cba) === 1) { dono.set(p.c.cba, p.d); dono.set(p.d.cba, p.c); }
      else [p.c.cba, p.d.cba].forEach(k => { if (qt.get(k) > 1) travada.add(k); });
    }
  }
  const minhas = new Map();
  for (const l of ls.filter(x => x.conta === num(agn))) {
    const o = dono.get(l.cba); if (!o) continue;
    minhas.set(l.cba, { cba: o.cba, conta: o.conta, conta_nome: o.conta_nome, org: o.org, fil: o.fil, fil_nome: o.fil_nome, data: o.data, hist: o.hist, conciliada: o.conciliada,
      mesma_raiz: !!l.raiz && l.raiz === o.raiz, mesma_org: l.org === o.org });
  }
  return minhas;
}

// ---------------------------------------------------------------------------------------------------- o motor
export async function motor(agn, filtro = {}) {
  const P = await params();
  const conta = await contaInfo(agn);
  if (!conta) { const e = new Error('Conta fora do escopo do Baixar e Conciliar'); e.statusCode = 404; throw e; }
  const fim = ehData(filtro.fim) ? filtro.fim : isoHoje();
  const ini = ehData(filtro.ini) ? filtro.ini : addDias(fim, -60);
  const nat = filtro.tipo === 'P' ? 'D' : filtro.tipo === 'R' ? 'C' : null;
  const linhas = await linhasPendentes(agn, ini, fim, { nat, tpd: filtro.tpd });
  const orgs = [...new Set(linhas.map(l => l.org).filter(Boolean))];
  const temD = linhas.some(l => l.nat === 'D'), temC = linhas.some(l => l.nat === 'C');
  const [movs, deps, candP, candR, cps, vizinhas, chdev] = await Promise.all([
    movsPendentes(agn, addDias(ini, -P.janela), addDias(fim, P.janela)), deparas(),
    temD ? titulosCandidatos('P', orgs, ini, fim, P, null) : [], temC ? titulosCandidatos('R', orgs, ini, fim, P, filtro.forma) : [],
    linhas.length ? outrasPontas(agn, ini, fim).catch(() => new Map()) : new Map(),
    linhas.length ? linhasPendentes(agn, addDias(ini, -P.janela), addDias(fim, P.janela), { nat, tpd: filtro.tpd }) : [],
    chequesDevolvidos(linhas).catch(() => new Map()),
  ]);
  const regrasRec = linhas.some(l => l.nat === 'C') ? (await regrasRecDesp().catch(() => [])).filter(r => r.ativo) : [];
  if (conta.loja) await clientePorOperacao(movs.filter(m => !m.cp_agn && m.nat === 'D')).catch(() => {});   // [23/11] adiantamento 704 da tela do Mega
  if (conta.loja) await restosPorOperacao(movs.filter(m => m.nat === 'D')).catch(() => {});                  // [04/12] restos ate 0,99 (sql/62)
  // [27/11/2026] so loja: calendario de dias uteis da janela (falhou = regra do dia util desligada, fica como antes)
  const uteis = conta.loja && linhas.length ? await diasUteis(addDias(ini, -P.janela - 7), addDias(fim, P.janela + 7), conta.fil_id).catch(() => null) : null;
  // [28/10/2026] rivais de fora do periodo filtrado tambem disputam o lancamento (tela so em 23/10 nao pode dar a 23/10 o lancamento da linha de 21/10)
  const naTela = new Set(linhas.map(l => l.cba));
  const rivaisPool = [...linhas, ...vizinhas.filter(v => !naTela.has(v.cba))];
  const depAtivos = deps.filter(d => d.ativo);
  const itens = [];
  const base = l => ({ id: `L${l.cba}`, linhas: [{ cba: l.cba, data: l.data, valor: l.vl, natureza: l.nat, historico: l.hist, documento: l.doc, tpd: l.tpd, arquivo: l.arquivo, fil: l.fil }], valor_banco: l.vl, data: l.data, org: l.org,
    tpd_fin: tpdFinDe(l), doc_fin: docFinDe(l), titulos: [], candidatos: [], movs: [], depara: null, motivo: '', selecionado: false });

  // 0) [29/10/2026] cobranca do dia fechada no centavo: lote nivel 1 (o robo da cobranca concilia sozinho); vem antes de tudo para nenhuma
  //    baixa do retorno ser pega por outra linha de mesmo valor
  for (const g of lotesCobranca(linhas, movs)) {
    g.movs.forEach(m => (m.usado = true)); g.linhas.forEach(l => (l.casada = true));
    itens.push({ ...base(g.linhas[0]), linhas: g.linhas.map(l => base(l).linhas[0]), valor_banco: r2(cents(g.linhas) / 100), situacao: 'lote', tipo: 'C', nivel: 1, confianca: 'alta', selecionado: true, auto_cob: true, movs: g.movs,
      motivo: `Cobranca de ${g.dia}: ${g.linhas.length} linha(s) do extrato${g.qrs ? ` (${g.qrs} PIX QRS)` : ''} = soma das ${g.movs.length} baixa(s) do retorno do mesmo dia` });
  }

  // 0c) [23/11/2026] DEPOSITO EM DINHEIRO DO DIA (so conta de loja): todas as linhas "DEP DIN ..." do dia = UMA transferencia 712 da conta do
  //     dinheiro (CTA_IN_AGN_DINHEIRO, 24566) para o banco. Ja lancada (TRANSFC pendente no mesmo dia com a soma) -> lote para conciliar, marcado;
  //     712 do dia com outro valor -> divergente (nao lanca outra); nada -> Decidir com "Lancar deposito em dinheiro" (CCS_P_GFIN_BXC_DEPDIN, sql/43).
  if (conta.loja) {
    const depDin = l => l.nat === 'C' && /^DEP\s+DIN/i.test(l.hist || '');
    for (const dia of [...new Set(linhas.filter(l => !l.casada && depDin(l)).map(l => l.data))].sort()) {
      const ls = linhas.filter(l => !l.casada && depDin(l) && l.data === dia);
      const soma = r2(cents(ls) / 100);
      const t712 = movs.filter(m => !m.usado && m.nat === 'D' && m.acao === 712 && m.data === dia);
      const igual = t712.find(m => Math.abs(m.vl - soma) < 0.005);
      const itd = { ...base(ls[0]), linhas: ls.map(l => base(l).linhas[0]), valor_banco: soma, loja: true };
      ls.forEach(l => (l.casada = true));
      if (igual) {
        igual.usado = true;
        itens.push({ ...itd, situacao: 'lote', tipo: 'C', nivel: 2, confianca: 'media', selecionado: true, movs: [igual],
          motivo: `Deposito em dinheiro de ${dia}: ${ls.length} deposito(s) = transferencia ${igual.doc || igual.lancto} ja lancada no Mega` });
      } else {
        itens.push({ ...itd, situacao: 'decidir', tipo: 'R', confianca: 'baixa', movs: [], candidatos: [],
          depdin: { qt: ls.length, soma, conta: conta.dinheiro, existentes: t712.map(m => ({ lancto: m.lancto, doc: m.doc, vl: m.vl, hist: m.hist })) },
          motivo: t712.length ? `Deposito em dinheiro de ${dia}: ${ls.length} deposito(s) somam ${soma.toFixed(2)}, mas a transferencia do dia no Mega tem outro valor (${t712.map(m => m.vl.toFixed(2)).join(', ')}): confira antes de lancar`
            : !conta.dinheiro ? `Deposito em dinheiro de ${dia}: configure a conta do dinheiro desta loja (Configuracao)`
            : `Deposito em dinheiro de ${dia}: ${ls.length} deposito(s) somam ${soma.toFixed(2)} e nao ha transferencia no Mega: lance o deposito` });
      }
    }
  }

  for (const l of [...linhas].sort((a, b) => b.vl - a.vl)) {
    if (l.casada) continue;
    const it = base(l);
    // 0b) [03/11/2026] cheque recebido devolvido (CHRD): nunca vira pagamento/conciliacao; so informa o cheque e as parcelas dele
    if (l.tpd === 'CHRD') {
      const d = chdev.get(l.cba) || { banco: '?', numero: '?', alinea: '?', cheque: null, candidatos: 0, titulos: [] };
      itens.push({ ...it, situacao: 'informativo', tipo: 'I', confianca: 'alta', chdev: d, motivo: motivoChdev(d, P) });
      continue;
    }
    // 1) aplicacao automatica: so informa, salvo de-para COM "historico contem" (rendimento liquido na c/c). [28/10/2026] antes o
    //    INFORMATIVOS vinha antes do de-para e REND/IR/IOF do lote da aplicacao caiam em titulos a pagar (ICMS "fecha com encargos").
    const aplic = INFORMATIVOS.has(l.tpd) || loteAplicacao(l);
    // 2) de-para: movimento real
    // [07/12/2026] conta de loja: de-para do modo titulo (AP ao banco) so com "historico contem" ou conta especifica. O de-para 3 generico (TARBANC)
    // e da industria; nas lojas so a tarifa da maquininha (de-para 23, MAQUININHA, desmarcado) e lancada pelo Gestor, pedido do Alexandre.
    const depOk = d => !(conta.loja && d.modo === 'T' && !d.hist_like && !d.conta);
    const dep = depAtivos.find(d => depOk(d) && (!aplic || d.hist_like) && d.tpd === l.tpd && d.natureza === l.nat && (!d.banco || d.banco === l.banco) && (!d.conta || d.conta === conta.agn_id) && (!d.hist_like || l.hist.toUpperCase().includes(d.hist_like.toUpperCase())));
    const pushDep = () => { const ok = !!dep.classe && (dep.agn_id || conta.agn_banco);
      itens.push({ ...it, situacao: ok ? 'real' : 'decidir', tipo: 'A', confianca: ok ? 'alta' : 'baixa', depara: dep, selecionado: ok && dep.auto,
        motivo: !ok ? 'De-para sem classe financeira ou sem agente contraparte: configure em Baixar e conciliar > Configuracao'
        : dep.modo === 'T' ? `${dep.historico || dep.tpd}: gera titulo a pagar ${dep.acao_tit} (${dep.tpd_tit}) ao banco ${dep.agn_id || conta.agn_banco} na classe ${dep.classe} / CC ${dep.ccusto}, baixa e concilia`
        : `${dep.historico || dep.tpd}: lanca ${dep.acao === 710 ? 'saida' : 'entrada'} avulsa na classe ${dep.classe} e concilia` }); };
    // [07/12/2026] modo titulo (tarifa da maquininha nas lojas): se ja existe AP em aberto ao banco, na filial da linha, com o mesmo saldo, baixa
    // ESSA AP e concilia em vez de gerar outra. Caso 403 em 02/12: APs manuais de 43,80 / 87,00 / 2,65 ao 4678 abertas e as linhas do banco pendentes.
    const apDoBanco = (d = dep) => {
      if (!d || d.modo !== 'T' || l.nat !== 'D') return null;
      const agnB = d.agn_id || conta.agn_banco, fil = l.fil || conta.fil_id;
      if (!agnB) return null;
      return candP.filter(t => !t.usado && t.agn_id === agnB && (!fil || t.fil_id === fil) && Math.abs(t.saldo - l.vl) < 0.005)
        .sort((a, b) => Math.abs(dias(a.venc, l.data)) - Math.abs(dias(b.venc, l.data)))[0] || null;
    };
    const pushDepOuAp = () => {
      const t = apDoBanco();
      if (!t) return pushDep();
      t.usado = true; l.casada = true;
      const atraso = Math.max(0, dias(l.data, t.venc));
      itens.push({ ...it, situacao: 'pronto', tipo: 'P', confianca: 'media', selecionado: false, ap_existente: true,
        titulos: [tituloSaida(t, { valor: t.saldo, juros: 0, multa: 0, desconto: 0, atraso }, Math.abs(dias(t.venc, l.data)))],
        motivo: `${dep.historico || dep.tpd}: ja existe titulo a pagar ${t.doc || t.lancto} de ${t.venc} ao banco com o mesmo valor: baixa esse titulo e concilia (nao gera outro)` });
    };
    // [03/12/2026] Quality 04/11: "TAR MANUT CONTA" 87,00 e "TAR PIX QR LIQ" com o PGTOM ja lancado pela tela do Mega (1657/1659) apareciam so como
    // "lancar pelo de-para" (e o robo, com de-para automatico, lancaria DE NOVO). O de-para vinha antes do passo 3 e nunca olhava o Mega.
    // Agora: se ha lancamento pendente no Mega com o mesmo valor e natureza na janela, segue para o passo 3 (conciliar); o de-para so lanca
    // quando nao ha nada no Mega. Se o passo 3 nao ficar com o par (outra linha mais perto), volta para o de-para (nunca cai em titulos).
    const depJaNoMega = dep && movs.some(m => !m.usado && m.nat === (l.nat === 'D' ? 'C' : 'D') && Math.abs(m.vl - l.vl) < 0.005 && Math.abs(dias(m.data, l.data)) <= P.janela);
    if (dep && !depJaNoMega) { pushDepOuAp(); continue; }
    if (aplic && !dep) { itens.push({ ...it, situacao: 'informativo', tipo: 'I', confianca: 'alta', motivo: motivoAplic(l) }); continue; }
    // 3) ja existe o lancamento no Mega: so conciliar. [26/10/2026] por NIVEIS (antes: so valor + natureza +-janela, o mais proximo,
    //    marcado e no robo). Nivel 1 = alta (robo); 2 = media (marcado, confirma); 3 = baixa (o usuario escolhe entre os candidatos).
    const natMega = l.nat === 'D' ? 'C' : 'D';
    // [28/10/2026] transferencia (712) ja lancada: e da linha cuja outra ponta e a conta do outro lado dela (cp_agn); outra ponta diferente = nao e desta linha
    const cp = cps.get(l.cba);
    const pontaDe = o => cps.get(o.cba)?.conta;
    const cand = movs.filter(m => !m.usado && m.nat === natMega && Math.abs(m.vl - l.vl) < 0.005 && Math.abs(dias(m.data, l.data)) <= P.janela)
      .filter(m => !(m.acao === 712 && m.cp_agn && cp && cp.conta !== m.cp_agn))
      .filter(m => !(m.acao === 712 && m.cp_agn && !cp && linhas.some(o => o.cba !== l.cba && !o.casada && o.nat === l.nat && Math.abs(o.vl - l.vl) < 0.005 && Math.abs(dias(o.data, m.data)) <= P.janela && pontaDe(o) === m.cp_agn)))
      .sort((a, b) => ((b.acao === 712 && cp && b.cp_agn === cp.conta) - (a.acao === 712 && cp && a.cp_agn === cp.conta))
        || (dataNoHist(l, b) - dataNoHist(l, a))   // [30/11/2026] data que o banco poe no historico da linha (PIX QRS "...MESS31/10") = data do lancamento: vem primeiro
        || Math.abs(dias(a.data, l.data)) - Math.abs(dias(b.data, l.data)));
    const afim = !!(cand.length && cand[0].acao === 712 && cp && cand[0].cp_agn === cp.conta);
    // [28/10/2026] varias linhas do banco com o mesmo valor e um lancamento so (ex.: 4 PIX de 50.000 em 22, 23, 26 e 27/10 x 1 baixa de 22/10):
    // o lancamento fica com a linha mais proxima dele; as outras seguem para os titulos em vez de apontar todas para o mesmo lancamento.
    const maisPertoDe = m => rivaisPool.filter(o => !o.casada && o.nat === l.nat && Math.abs(o.vl - l.vl) < 0.005 && Math.abs(dias(o.data, m.data)) <= P.janela)
      .every(o => Math.abs(dias(l.data, m.data)) <= Math.abs(dias(o.data, m.data)) || (dataNoHist(l, m) && !dataNoHist(o, m)));
    // [30/11/2026] o candidato mais proximo e de OUTRA linha mais perto dele: tenta os proximos antes de desistir. Caso 21725: linha 03/11
    // "PIX QRS MANOEL MESS31/10" (32,00) pegava o 706 de 04/11 (que e da linha de 04/11), desistia e ia para "marque os lancamentos",
    // com o 706 4926175 de 31/10 livre e sem rival.
    if (!afim && cand.length > 1 && !maisPertoDe(cand[0])) { const k = cand.findIndex(maisPertoDe); if (k > 0) cand.unshift(...cand.splice(k, 1)); }
    const maisPerto = cand.length && (afim || maisPertoDe(cand[0]));
    if (cand.length && maisPerto) {
      const rivais = linhas.filter(o => o.cba !== l.cba && !o.casada && o.nat === l.nat && Math.abs(o.vl - l.vl) < 0.005 && Math.abs(dias(o.data, cand[0].data)) <= P.janela).length;
      const unico = afim || (cand.length === 1 && rivais === 0);
      let av0 = nivelDoPar(l, cand[0], unico, P.diasForte);
      // [27/11/2026] CONTA DE LOJA: lancamento do Mega a ate 1 dia util da linha (sab/dom/feriado nao contam), tipo compativel e par unico
      // NESSE 1 dia util (um lancamento so e uma linha so do banco com o valor) = nivel 2 mesmo sem nome no historico. Industria nao entra.
      let du = null;
      if (uteis && av0.nivel === 3 && av0.compat && !afim && (du = difUteis(l.data, cand[0].data, uteis)) <= 1) {
        const perto = (a, b) => difUteis(a, b, uteis) <= 1;
        const nMov = cand.filter(m => perto(m.data, l.data)).length;
        const nLin = rivaisPool.filter(o => !o.casada && o.nat === l.nat && Math.abs(o.vl - l.vl) < 0.005 && perto(o.data, cand[0].data)).length;
        // historico do lancamento com data (ex.: 704 "PIX ITAU DIA 24/11/2026") diferente da data da linha = e de outro PIX (extrato daquele
        // dia ainda nao importado): nao sobe. Medido em 26/11 na 21725: SOARES 3.000 x adiantamento do AUDOMAR (PIX de 24/11).
        const dl = l.data.slice(8, 10) + '/' + l.data.slice(5, 7);
        const datasHist = [...String(cand[0].hist || '').matchAll(/\b(\d{2})\/(\d{2})\b/g)].map(x => `${x[1]}/${x[2]}`);
        const outraData = datasHist.length > 0 && !datasHist.includes(dl);
        if (nMov === 1 && nLin === 1 && !outraData) av0 = { ...av0, nivel: 2, loja_du: true };
      }
      // [30/11/2026] a data do PIX no historico da linha e a do lancamento, e so ele tem essa data entre os candidatos: sobe para nivel 2 (marcado)
      const dataHist = !afim && dataNoHist(l, cand[0]) && cand.filter(m => dataNoHist(l, m)).length === 1;
      if (dataHist && av0.nivel === 3 && av0.compat) av0 = { ...av0, nivel: 2, data_hist: true };
      // [28/10/2026] a outra ponta desta linha e a conta do outro lado da transferencia: vale como identidade
      const av = afim ? { ...av0, ident: true, nivel: av0.compat && av0.d === 0 ? 1 : 2 } : av0;
      const porque = [av.d === 0 ? 'mesma data' : av.loja_du ? `${av.d} dia(s) corrido(s) = ${du} dia util (loja)` : `${av.d} dia(s) de diferenca`, av.loja_du ? 'par unico no dia util' : unico ? 'par unico' : `${cand.length} lancamento(s) e ${rivais + 1} linha(s) do banco com esse valor`,
        av.compat ? 'tipo compativel' : `tipo ${l.tpd} x ${cand[0].tpd} fora do padrao`, ...(av.data_hist ? ['data do PIX no historico do banco confere'] : []), afim ? `outra ponta na conta ${cp.conta}` : av.ident ? 'nome/documento confere' : 'sem nome no historico'].join(', ');
      if (av.nivel <= 2) {
        cand[0].usado = true; l.casada = true;
        itens.push({ ...it, situacao: 'conciliar', tipo: 'C', nivel: av.nivel, confianca: av.nivel === 1 ? 'alta' : 'media', selecionado: true, movs: [cand[0]],
          motivo: `Lancamento ${cand[0].lancto} de ${cand[0].data} ja esta no Mega (nivel ${av.nivel}: ${porque})` });
      } else {
        itens.push({ ...it, situacao: 'conciliar', tipo: 'C', nivel: 3, confianca: 'baixa', selecionado: false, movs: [], candidatos_mov: cand.slice(0, 8),
          motivo: `Possivel correspondencia, confirme o lancamento (nivel 3: ${porque})` });
      }
      continue;
    }
    if (dep) { pushDepOuAp(); continue; }   // [03/12/2026] linha com de-para que o passo 3 nao casou: lancamento pelo de-para, como antes
    // [07/12/2026] tarifa do banco que o de-para do modo titulo NAO cobre (de-para 3 so "MAQUININHA"): nunca cai na busca geral de titulos
    // (casava a AP de 87,00 da filial 403 nas contas da 401/402/404 e a NF 9,78 da ENTER na tarifa de 9,60, marcada). So AP ao proprio banco
    // na filial da linha com o mesmo saldo (desmarcada); senao Decidir sem candidatos.
    const depTar = !dep && l.nat === 'D' ? depAtivos.find(d => d.modo === 'T' && d.tpd === l.tpd && d.natureza === l.nat && (!d.banco || d.banco === l.banco) && (!d.conta || d.conta === conta.agn_id)) : null;
    if (depTar) {
      const t = apDoBanco(depTar);
      if (t) {
        t.usado = true; l.casada = true;
        itens.push({ ...it, situacao: 'pronto', tipo: 'P', confianca: 'media', selecionado: false, ap_existente: true,
          titulos: [tituloSaida(t, { valor: t.saldo, juros: 0, multa: 0, desconto: 0, atraso: Math.max(0, dias(l.data, t.venc)) }, Math.abs(dias(t.venc, l.data)))],
          motivo: `Tarifa bancaria: titulo a pagar ${t.doc || t.lancto} de ${t.venc} ao banco com o mesmo valor: baixa esse titulo e concilia` });
      } else itens.push({ ...it, situacao: 'decidir', tipo: 'P', confianca: 'baixa', tarifa: true, motivo: `Tarifa bancaria${conta.loja ? ' em conta de loja (o Gestor so lanca a da maquininha)' : ' fora do de-para'}: sem titulo a pagar ao banco nesta filial com o mesmo valor; lance pelo Mega` });
      continue;
    }
    // 4) lote de cobranca: soma das baixas do retorno. [29/10/2026] so baixas COB (antes qualquer entrada do dia: depositos e transferencias
    //    fechavam a soma por coincidencia); o dia inteiro fechado ja saiu no passo 0, aqui sobra o que nao fecha (o usuario confere)
    if (linhaCob(l)) {
      const pool = movs.filter(m => !m.usado && m.nat === 'D' && m.tpd === 'COB' && Math.abs(dias(m.data, l.data)) <= P.janela).sort((a, b) => b.vl - a.vl);
      const mesmoDia = pool.filter(m => m.data === l.data);
      let achado = null;
      if (mesmoDia.length && Math.abs(mesmoDia.reduce((s, m) => s + m.vl, 0) - l.vl) < 0.005) achado = mesmoDia;
      else if (pool.length && pool.length <= 60) achado = subconjunto(pool, l.vl, 60);
      // [26/10/2026] lote: soma exata do mesmo dia = nivel 2 (marcado, confirma); subconjunto de dias diferentes = nivel 3 (o usuario confere)
      if (achado) { const dia = achado === mesmoDia; achado.forEach(m => (m.usado = true)); itens.push({ ...it, situacao: 'lote', tipo: 'C', nivel: dia ? 2 : 3, confianca: dia ? 'media' : 'baixa', selecionado: dia, movs: achado, motivo: `Liquidacao de cobranca = soma de ${achado.length} baixa(s) do retorno${dia ? ' do mesmo dia' : ' de dias proximos'}` }); continue; }
      itens.push({ ...it, situacao: 'decidir', tipo: 'C', confianca: 'baixa', movs: pool.slice(0, 40), motivo: pool.length ? 'Liquidacao de cobranca sem combinacao exata de baixas do retorno: confira o retorno do banco' : 'Liquidacao de cobranca sem baixas de retorno no Mega: o retorno do banco nao entrou' });
      continue;
    }
    // 4b) [23/11/2026] CONTA DE LOJA (CTA_CH_LOJA = 'S', sql/42): a baixa automatica do varejo ja baixou os titulos, entao a ENTRADA so
    //     concilia com os lancamentos que ja estao no Mega (N x 1), nunca baixa titulo. Ex.: PIX 9.500 = baixa 996,00 + baixa 8.498,30 + adiant. 5,70.
    //     (a) lancamentos do MESMO cliente (contraparte) que somam o valor: conciliar marcado, confianca media (o robo so usa 'alta');
    //     (b) senao combinacao UNICA de ate 4 lancamentos do mesmo dia: conciliar desmarcado, confianca baixa (a usuaria confere);
    //     (c) senao Decidir com os lancamentos pendentes da conta para ela marcar (soma tem que fechar). Sem candidatos de titulo.
    if (conta.loja && l.nat === 'C') {
      const pool = movs.filter(m => !m.usado && m.nat === 'D' && Math.abs(dias(m.data, l.data)) <= P.janela)
        .sort((a, b) => Math.abs(dias(a.data, l.data)) - Math.abs(dias(b.data, l.data)) || b.vl - a.vl);
      // a soma automatica so com tipo compativel; a lista manual (c) mostra todos. Deposito da REDE: sem soma automatica (parcelas de cartao do
      // cliente generico fecham por coincidencia); o caminho certo e a Conciliacao de Cartao (deposito montado pelo arquivo da Rede).
      const rede = /^REDE\b/i.test(l.hist || '');
      // [02/12/2026] fora da soma automatica: lancamento que tem linha PROPRIA do banco com o mesmo valor (como no 4c). Caso 21725 em 30/11:
      // "PIX TRANSF APARECI28/11" (694) somava o 704 "PIX ITAU DIA 30/11/2026" de 455, par 1x1 de "PIX TRANSF AMANDA 28/11" (455), que
      // ficou com 5 baixas de CONSUMIDOR FINAL de 25 a 28/11. As linhas vao da maior para a menor; a menor ainda nao tinha passado pelo passo 3.
      const temLinhaPropria = m => rivaisPool.some(o => o.cba !== l.cba && !o.casada && o.nat === l.nat && Math.abs(o.vl - m.vl) < 0.005 && Math.abs(dias(o.data, m.data)) <= P.janela);
      const poolAuto = rede ? [] : pool.filter(m => compativelLoja(l, m) && !temLinhaPropria(m));
      let achado = null, conf = null, como = '';
      const porCli = new Map();
      // [02/12/2026] CONSUMIDOR FINAL (cliente generico da loja) nao e "mesmo cliente": dezenas de baixas de dias diferentes fecham qualquer valor
      // por coincidencia. Ele so entra na soma do mesmo dia (b), desmarcada.
      for (const m of poolAuto) if (m.cp_agn && !/CONSUMIDOR/i.test(m.contraparte || '')) { if (!porCli.has(m.cp_agn)) porCli.set(m.cp_agn, []); porCli.get(m.cp_agn).push(m); }
      const fechamCli = [];
      for (const g of porCli.values()) {
        if (g.length < 2 || g.length > 40) continue;
        const ord = [...g].sort((a, b) => b.vl - a.vl);
        const c = combinacoes(ord, l.vl, 10, 2);
        if (c.length === 1 && c[0]) fechamCli.push(c[0]);
        if (fechamCli.length > 1) break;
      }
      if (fechamCli.length === 1) { achado = fechamCli[0]; conf = 'media'; como = `${achado.length} lancamentos de ${(achado[0].contraparte || 'mesmo cliente').slice(0, 50)} somam o valor do banco`; }
      if (!achado) {
        const dia = poolAuto.filter(m => m.data === l.data).sort((a, b) => b.vl - a.vl).slice(0, 80);
        const c = dia.length >= 2 ? combinacoes(dia, l.vl, 4, 2) : [];
        if (c.length === 1 && c[0] && c[0].length >= 2) { achado = c[0]; conf = 'baixa'; como = `${achado.length} lancamentos do mesmo dia somam o valor do banco (combinacao unica, confira)`; }
      }
      if (achado) {
        achado.forEach(m => (m.usado = true)); l.casada = true;
        itens.push({ ...it, situacao: 'conciliar', tipo: 'C', nivel: 2, confianca: conf, selecionado: conf === 'media', loja: true, movs: achado,
          motivo: `Conta de loja: ${como} (titulos ja baixados pela baixa automatica)` });
      } else {
        itens.push({ ...it, situacao: 'decidir', tipo: 'R', confianca: 'baixa', loja: true, movs_pool: pool.slice(0, 400),   // [23/11] 60 cortava o dia cheio da 21725 (a tela filtra)
          motivo: rede ? 'Deposito da Rede em conta de loja: concilie pela Conciliacao de Cartao ou marque aqui os lancamentos do Mega que somam o valor do banco'
            : pool.length ? 'Conta de loja: marque os lancamentos do Mega que somam o valor do banco (titulos ja baixados pela baixa automatica)' : 'Conta de loja: nenhum lancamento pendente no Mega na janela; lance pelo Mega ou registre como adiantamento' });
      }
      continue;
    }
    // 4c) [30/11/2026] SAIDA JA PAGA NO MEGA EM MAIS DE UM LANCAMENTO (loja e industria). Pedido do Alexandre: "como ja tem dois titulos baixados,
    //     deveria sugerir somente a conciliacao, e nao mais a baixa". Caso: 21725 em 03/11, BOLETO PAGO GALLOTTI 1.718,56 = 705 PGTOM 1651 (410,00)
    //     + 1650 (1.308,56), os dois pendentes; o passo 3 so casa valor igual e o passo 5 so ve titulo com saldo -> "sem titulo correspondente".
    if (l.nat === 'D') {
      const sj = saidaJaBaixada(l, movs, rivaisPool, candP, P);
      if (sj) {
        sj.movs.forEach(m => (m.usado = true)); l.casada = true;
        itens.push({ ...it, situacao: 'conciliar', tipo: 'C', nivel: sj.nivel, confianca: sj.conf, selecionado: sj.conf === 'media', ja_baixado: true, movs: sj.movs,
          motivo: `${sj.como} (titulos ja baixados no Mega: so conciliar, sem nova baixa)` });
        continue;
      }
    }
    // 5) titulos em aberto
    const tipo = l.nat === 'D' ? 'P' : 'R';
    const cands = (tipo === 'P' ? candP : candR).filter(t => !t.usado);
    const marca = t => ({ ...t, ident: identidade(l, t), nome: nomeConfere(l.hist, t.agn_nome, t.fantasia), dist: Math.abs(dias(t.venc, l.data)) });
    const ordem = (a, b) => (b.ident - a.ident) || (b.nome - a.nome) || (a.dist - b.dist);
    const exatos = cands.filter(t => Math.abs(t.saldo - l.vl) < 0.005).map(marca).sort(ordem);
    let escolha = null, conf = null, motivo = '';
    if (exatos[0]) { escolha = [{ t: exatos[0], enc: { valor: exatos[0].saldo, juros: 0, multa: 0, desconto: 0, atraso: Math.max(0, dias(l.data, exatos[0].venc)) } }]; conf = (exatos[0].ident || exatos[0].nome) ? 'alta' : 'media'; motivo = exatos[0].ident ? 'Documento do titulo identificado no historico do banco' : exatos[0].nome ? 'Valor igual ao saldo e nome do agente no historico' : 'Valor igual ao saldo de um titulo em aberto'; }
    if (!escolha) {
      const comEnc = cands.map(marca).map(t => ({ t, enc: calcEncargos(tipo, t, l.vl, l.data, P) })).filter(x => x.enc).sort((a, b) => ordem(a.t, b.t));
      const pref = comEnc.find(x => x.t.ident || x.t.nome) || (comEnc.length === 1 ? comEnc[0] : null);
      if (pref) { escolha = [pref]; conf = (pref.t.ident || pref.t.nome) ? 'alta' : 'media'; motivo = pref.enc.desconto > 0 ? `Saldo menos desconto de R$ ${f2(pref.enc.desconto)} dentro da regra do titulo` : `Saldo mais encargos pela regra do titulo (${pref.enc.atraso} dia(s) de atraso)`; }
      else if (comEnc.length > 1) { it.candidatos = comEnc.slice(0, 5).map(x => ({ ...tituloSaida(x.t, x.enc, x.t.dist), confianca: (x.t.ident || x.t.nome) ? 'alta' : 'media' })); motivo = 'Mais de um titulo fecha com encargos: escolha'; }
    }
    if (!escolha) {
      const porAgn = new Map();
      for (const t of cands.map(marca)) { if (!porAgn.has(t.agn_id)) porAgn.set(t.agn_id, []); porAgn.get(t.agn_id).push(t); }
      // [28/10/2026] o dinheiro foi para/veio de outra conta do grupo (outra ponta achada): soma de varios titulos so vale se forem da empresa da outra
      //    ponta (ex.: a saida de 200.000 da Freedom para a Quality casava com 4 titulos de FOLHA que somavam 200.000 por coincidencia)
      const grupos = [...porAgn.values()].filter(g => g.length >= 2 && g.length <= 40 && (!cp || g[0].agn_id === cp.fil)).sort((a, b) => (b.some(x => x.nome || x.ident) - a.some(x => x.nome || x.ident)));
      for (const g of grupos) {
        const sub = subconjunto([...g].sort((a, b) => b.saldo - a.saldo).map(t => ({ ...t, vl: t.saldo })), l.vl, P.maxTitulos, 60000);
        if (sub) { escolha = sub.map(t => ({ t, enc: { valor: t.saldo, juros: 0, multa: 0, desconto: 0, atraso: Math.max(0, dias(l.data, t.venc)) } })); conf = sub.some(t => t.nome || t.ident) ? 'alta' : 'media'; motivo = `${sub.length} titulos do mesmo agente somam o valor do banco`; break; }
      }
    }
    // [03/11/2026] a mesma conta atende mais de uma filial (14424 = 100 e 200): titulo "gemeo" em OUTRA filial (mesmo agente, mesmo saldo e
    //    mesmo vencimento, ex.: NF 1549 fil 100 x NF 1550 fil 200 da PONTEK) torna a escolha ambigua -> Decidir com as duas, o usuario escolhe a filial
    if (escolha?.length === 1) {
      const e0 = escolha[0].t;
      const gemeos = cands.filter(t => t.id !== e0.id && t.agn_id === e0.agn_id && t.fil_id !== e0.fil_id && Math.abs(t.saldo - e0.saldo) < 0.005 && t.venc === e0.venc);
      if (gemeos.length) {
        const opc = [escolha[0], ...gemeos.map(t => ({ t: marca(t), enc: escolha[0].enc.desconto > 0 || escolha[0].enc.juros > 0 ? (calcEncargos(tipo, t, l.vl, l.data, P) || escolha[0].enc) : escolha[0].enc }))];
        it.candidatos = opc.map(x => ({ ...tituloSaida(x.t, x.enc, x.t.dist ?? Math.abs(dias(x.t.venc, l.data))), confianca: 'media' }));
        itens.push({ ...it, situacao: 'decidir', tipo, confianca: 'baixa', motivo: `Titulos iguais do mesmo agente em filiais diferentes (${[...new Set(opc.map(x => x.t.fil_id))].join(' e ')}): escolha de qual filial e o titulo` });
        continue;
      }
    }
    if (escolha) {
      escolha.forEach(x => { const orig = cands.find(t => t.id === x.t.id); if (orig) orig.usado = true; });
      itens.push({ ...it, situacao: 'pronto', tipo, confianca: conf, selecionado: conf === 'alta', titulos: escolha.map(x => tituloSaida(x.t, x.enc, x.t.dist)), motivo });
      continue;
    }
    if (!it.candidatos.length) {
      const aprox = cands.map(marca).filter(t => t.nome || t.ident || Math.abs(t.saldo - l.vl) / l.vl <= 0.05).sort((a, b) => ordem(a, b) || (Math.abs(a.saldo - l.vl) - Math.abs(b.saldo - l.vl))).slice(0, 5);
      it.candidatos = aprox.map(t => ({ ...tituloSaida(t, { valor: Math.min(t.saldo, l.vl), juros: 0, multa: 0, desconto: 0, atraso: Math.max(0, dias(l.data, t.venc)) }, t.dist), confianca: (t.ident || t.nome) ? 'media' : 'baixa' }));
      motivo = aprox.length ? 'Nenhum titulo fecha exatamente: candidatos por agente ou valor proximo' : (tipo === 'P' ? 'Pagamento sem titulo em aberto correspondente' : 'Recebimento sem titulo em aberto correspondente (adiantamento de cliente?)');
    }
    itens.push({ ...it, situacao: 'decidir', tipo, confianca: 'baixa', motivo });
  }

  // [25/10/2026] pedidos de liberacao de encargos pendentes (P) ou liberados (L) dos titulos listados: a tela mostra o estado e manda o ped_id
  // [28/10/2026] SEGUNDA PASSADA - pagamento agrupado pelo banco (SISPAG "PROG FORNECEDORES" sem nome no historico) que ficou sem candidato.
  //    O passo por agente acima so olha agentes com ate 40 titulos na janela (a TALUMI tem 100+). Aqui: so linhas 'decidir' SEM candidato
  //    (nao tira titulo de quem casou), titulos do mesmo agente que vencem ate 1 dia da data do banco, ate 3 titulos e combinacao UNICA no
  //    agente e entre agentes (varias guias pequenas da SEFAZ fecham qualquer valor por coincidencia: ai fica para a busca manual). Media, nunca robo.
  for (const it of itens.filter(i => i.situacao === 'decidir' && ['P', 'R'].includes(i.tipo) && !i.loja && !i.tarifa && !i.candidatos.length && !i.movs.length).sort((a, b) => b.valor_banco - a.valor_banco)) {   // [23/11] loja nunca baixa titulo
    const pool = (it.tipo === 'P' ? candP : candR).filter(t => !t.usado && Math.abs(dias(t.venc, it.data)) <= 1);
    const achados = [];
    for (const g of porAgente(pool)) {
      if (g.length < 2) continue;
      achados.push(...combinacoes([...g].sort((a, b) => b.saldo - a.saldo).map(t => ({ ...t, vl: t.saldo })), it.valor_banco, 3, 2 - achados.length));
      if (achados.length > 1) break;
    }
    if (achados.length !== 1 || !achados[0]) continue;
    const sub = achados[0];
    sub.forEach(x => { const o = pool.find(t => t.id === x.id); if (o) o.usado = true; });
    Object.assign(it, { situacao: 'pronto', confianca: 'media', selecionado: false, motivo: `${sub.length} titulos de ${sub[0].agn_nome} com vencimento na data do banco somam o valor (combinacao unica)`,
      titulos: sub.map(t => tituloSaida(t, { valor: t.saldo, juros: 0, multa: 0, desconto: 0, atraso: Math.max(0, dias(it.data, t.venc)) }, Math.abs(dias(t.venc, it.data)))) });
  }

  // [28/10/2026] SUGESTOES DE LANCAMENTO PELO EXTRATO (flag na tela, desligada; o robo nunca usa). Decisoes do Alexandre:
  //  - adiantamento de cliente (704) em TODA entrada, menos a ja casada com certeza (conciliar alta/media), lote, de-para e informativo;
  //    cliente ja preenchido quando a outra ponta e de outra empresa do grupo (a FIL dona da conta que pagou);
  //  - adiantamento a fornecedor (702) na saida cuja outra ponta e outra empresa do grupo e que nao tem lancamento no Mega (varrido acima);
  //  - transferencia entre contas (712) quando a outra ponta tem a mesma raiz de CNPJ (concilia as duas linhas, se a outra estiver aberta).
  for (const it of itens) {
    if (it.linhas.length !== 1) continue;
    const l = it.linhas[0], cp = cps.get(l.cba);
    if (cp) it.outra_ponta = cp;
    if (['informativo', 'lote', 'real'].includes(it.situacao) || (it.situacao === 'conciliar' && it.nivel <= 2) || (it.tipo === 'C' && it.situacao === 'decidir')) continue;   // C em decidir = liquidacao de cobranca
    const grupo = cp && !cp.mesma_raiz ? { agn: cp.fil, nome: cp.fil_nome } : null;
    const sug = {};
    if (l.natureza === 'C') sug.adcli = { agn: grupo?.agn || null, nome: grupo?.nome || '', classe: 505, ccusto: 196 };
    // [03/11/2026] 721 recebimento indevido (813/196) e 711 recuperacao de despesas (regra por historico ou 571/135, agente 2400)
    if (l.natureza === 'C') sug.adcliind = { agn: grupo?.agn || null, nome: grupo?.nome || '', classe: 813, ccusto: 196 };
    if (l.natureza === 'C') {
      const rg = regrasRec.find(r => String(l.historico || '').toUpperCase().includes(r.hist_like.toUpperCase()));
      sug.recdesp = { agn: rg?.agn || 2400, nome: rg?.agn ? (rg.agn_nome || '') : 'MOVIMENTO A VISTA', classe: rg?.classe || 571, ccusto: rg?.ccusto || 135, regra: rg ? rg.descricao || rg.hist_like : null };
    }
    if (l.natureza === 'D' && grupo) sug.adfor = { agn: grupo.agn, nome: grupo.nome, classe: 500, ccusto: 232 };
    if (cp && cp.mesma_raiz && cp.mesma_org) sug.transf = { conta: cp.conta, conta_nome: cp.conta_nome, cba2: cp.conciliada ? null : cp.cba, data: cp.data, conciliada: cp.conciliada, ccusto: 215 };
    // [03/11/2026] outra ponta nao importada ainda (ex.: PIX TRANSF QUALITY 242.000 de 30/10 sem o extrato da conta de origem): o usuario escolhe a conta.
    //    CCS_P_GFIN_BXC_LANC_X ja aceita TRANSF sem P_CBA2 e confere raiz de CNPJ e duplicidade; a linha da outra conta concilia depois com o lancamento.
    else sug.transf_manual = { ccusto: 215 };
    if (Object.keys(sug).length) it.sugestao = sug;
  }

  await anexarPedidos(itens.flatMap(i => [...(i.titulos || []), ...(i.candidatos || [])]));

  // [03/12/2026] CONTA DE LOJA - TROCAR a sugestao: "PIX TRANSF JOSE BA04/11" 259,00 veio somado com 2 lancamentos do JOELSON (4b) que nao eram dele.
  // Item de conciliar de ENTRADA (1 linha) ganha loja: true e a tela monta a lista a partir de movs_loja (uma vez so na resposta, nao por item):
  // lancamentos de saida pendentes na janela que ninguem pegou + os que o proprio item pegou (dono). A tela filtra por item (dono e data).
  let movsLoja = null;
  if (conta.loja) {
    const dono = new Map();
    for (const it of itens) {
      if (it.situacao !== 'conciliar' || it.movs_pool || it.depdin || (it.linhas || []).length !== 1 || it.linhas[0].natureza !== 'C') continue;
      it.loja = true; it.trocavel = true;
      for (const m of it.movs || []) dono.set(m.lancto, it.id);
    }
    const de = addDias(ini, -P.janela), ate = addDias(fim, P.janela);
    movsLoja = movs.filter(m => m.nat === 'D' && m.data >= de && m.data <= ate && (!m.usado || dono.has(m.lancto)))
      .map(m => ({ seq: m.seq, lancto: m.lancto, data: m.data, vl: m.vl, tpd: m.tpd, doc: m.doc, hist: m.hist, contraparte: m.contraparte, cp_agn: m.cp_agn, restos: m.restos || undefined, dono: dono.get(m.lancto) || null }));
  }

  let lista = itens;
  if (filtro.busca) {
    const q = String(filtro.busca).toUpperCase();
    lista = itens.filter(i => JSON.stringify([i.linhas.map(x => [x.historico, x.documento]), i.titulos.map(t => [t.agn_nome, t.doc]), i.candidatos.map(t => [t.agn_nome, t.doc])]).toUpperCase().includes(q));
  }
  const soma = arr => r2(arr.reduce((s, i) => s + i.valor_banco, 0));
  const g = s => lista.filter(i => i.situacao === s);
  const resumo = { linhas: lista.length, prontos: g('pronto').length, decidir: g('decidir').length, reais: g('real').length, lotes: g('lote').length, conciliar: g('conciliar').length, informativos: g('informativo').length,
    valor_prontos: soma(g('pronto')), valor_decidir: soma(g('decidir')), valor_total: soma(lista.filter(i => i.situacao !== 'informativo')), selecionados: lista.filter(i => i.selecionado).length };
  const ordemSit = { pronto: 0, real: 1, conciliar: 2, lote: 3, decidir: 4, informativo: 5 };
  lista.sort((a, b) => (ordemSit[a.situacao] - ordemSit[b.situacao]) || (b.valor_banco - a.valor_banco));
  return { conta, periodo: { ini, fim }, params: { tolerancia: P.tolerancia, janela: P.janela, max_titulos: P.maxTitulos, teto_robo: P.tetoRobo, robo_ativo: P.roboAtivo, exige_comprov: P.exigeComprov, comprov_acima: P.comprovAcima }, resumo, itens: lista, ...(movsLoja ? { movs_loja: movsLoja } : {}) };
}

// ---------------------------------------------------------------------------------------------------- execucao (procedures)
const SQL_LOG = `
  SELECT L.LOG_IN_CODIGO, L.LOG_ST_TOKEN, L.LOG_CH_TIPO, L.LOG_CH_STATUS, L.LOG_CH_ORIGEM, L.ORG_IN_CODIGO, L.CTA_AGN_IN_CODIGO, L.FIL_IN_CODIGO, TO_CHAR(L.LOG_DT_BANCO,'YYYY-MM-DD') DT_BANCO,
         L.LOG_RE_VALOR_BANCO, L.LOG_RE_VALOR_TITULOS, L.LOG_RE_JUROS, L.LOG_RE_MULTA, L.LOG_RE_DESCONTO, L.LOG_IN_QT_TITULOS, L.LOG_ST_CBAS, L.LOG_ST_MOVS, L.TPD_FIN_ST_CODIGO, L.LOG_ST_DOC_FIN,
         L.ACAO_IN_CODIGO, L.ACAOM_IN_SEQUENCIA, L.MOV_SEQ_IN_CODIGO, L.LANCTO_FIN, L.LANCTO_CONTRA, L.CON_IN_SEQUENCIAL, L.DEP_IN_CODIGO, L.COMP_IN_CODIGO, L.USU_IN_CODIGO, L.USU_ST_LOGIN,
         TO_CHAR(L.LOG_DT_INCLUSAO,'YYYY-MM-DD HH24:MI') EM, L.EXT_ST_HISTORICO, L.EXT_ST_ARQUIVO, L.LOG_ST_MENSAGEM, L.EST_USU_ST_LOGIN, TO_CHAR(L.EST_DT,'YYYY-MM-DD HH24:MI') EST_EM,
         (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,50) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = L.CTA_AGN_IN_CODIGO) CONTA_NOME
    FROM MEGA.CCS_TB_GFIN_BXC_LOG L`;
const linhaLog = r => ({ log_id: num(r.LOG_IN_CODIGO), token: r.LOG_ST_TOKEN, tipo: r.LOG_CH_TIPO, status: r.LOG_CH_STATUS, origem: r.LOG_CH_ORIGEM, org: num(r.ORG_IN_CODIGO), conta_id: r.CTA_AGN_IN_CODIGO ? num(r.CTA_AGN_IN_CODIGO) : null, conta_nome: r.CONTA_NOME || '',
  fil_id: r.FIL_IN_CODIGO ? num(r.FIL_IN_CODIGO) : null, data_banco: r.DT_BANCO || '', valor_banco: num(r.LOG_RE_VALOR_BANCO), valor_titulos: num(r.LOG_RE_VALOR_TITULOS), juros: num(r.LOG_RE_JUROS), multa: num(r.LOG_RE_MULTA), desconto: num(r.LOG_RE_DESCONTO),
  qt_titulos: num(r.LOG_IN_QT_TITULOS), cbas: String(r.LOG_ST_CBAS || '').split(',').filter(Boolean).map(Number), movs: String(r.LOG_ST_MOVS || '').split(',').filter(Boolean), tpd_fin: r.TPD_FIN_ST_CODIGO || '', doc_fin: r.LOG_ST_DOC_FIN || '',
  acao: r.ACAO_IN_CODIGO ? num(r.ACAO_IN_CODIGO) : null, acaom: r.ACAOM_IN_SEQUENCIA ? num(r.ACAOM_IN_SEQUENCIA) : null, seq: r.MOV_SEQ_IN_CODIGO ? num(r.MOV_SEQ_IN_CODIGO) : null, lancto_fin: r.LANCTO_FIN ? num(r.LANCTO_FIN) : null,
  lancto_contra: r.LANCTO_CONTRA ? num(r.LANCTO_CONTRA) : null, con_id: r.CON_IN_SEQUENCIAL ? num(r.CON_IN_SEQUENCIAL) : null, dep_id: r.DEP_IN_CODIGO ? num(r.DEP_IN_CODIGO) : null, comp_id: r.COMP_IN_CODIGO ? num(r.COMP_IN_CODIGO) : null,
  usuario: r.USU_ST_LOGIN || '', usuario_id: r.USU_IN_CODIGO ? num(r.USU_IN_CODIGO) : null, em: r.EM || '', historico: r.EXT_ST_HISTORICO || '', arquivo: r.EXT_ST_ARQUIVO || '', mensagem: r.LOG_ST_MENSAGEM || '', estornado_por: r.EST_USU_ST_LOGIN || '', estornado_em: r.EST_EM || '' });

export async function lerLogPorToken(token) {
  const r = await megaQuery(`${SQL_LOG} WHERE L.LOG_ST_TOKEN = '${token}'`);
  return r[0] ? linhaLog(r[0]) : null;
}
const falhaComunicacao = (e, oque) => ({ status: 'X', mensagem: `Falha de comunicacao com o Mega (${String(e.message || e).slice(0, 160)}). Confira ${oque} no Mega antes de tentar de novo.` });

// executa UMA baixa (tipo P/R) - usado pela tela e pelo robo
// [27/11/2026] conciliacao de cartao (sql/45): item.desc_acao = 956 (taxa em acao propria) e item.movs_conc = [{seq,lancto}] ja existentes na
// mesma conciliacao. Sem eles = chamada de antes.
export async function executarBaixa(item, ctx) {
  const token = crypto.randomUUID();
  const tits = item.titulos.map(t => `${num(t.seq)}:${num(t.lancto)}:${f2(t.valor)}:${f2(t.juros)}:${f2(t.multa)}:${f2(t.desconto)}`).join(';');
  const cbas = item.cbas.map(Number).join(',');
  const plsql = `BEGIN MEGA.CCS_P_GFIN_BXC('${token}', '${item.tipo}', ${num(item.org)}, ${num(item.conta)}, ${dt(item.data)}, '${ascii(item.tpd_fin, 10)}', '${ascii(item.doc_fin, 30)}', '${ascii(item.hist, 400)}', ${ctx.usu}, '${ascii(ctx.login, 60)}', '${tits}', '${cbas}', '${ctx.origem}', '${ascii(item.arquivo, 120)}', ${item.comp_id ? num(item.comp_id) : 'NULL'}, '${ctx.simular ? 'S' : 'N'}'${item.desc_acao || item.movs_conc?.length || item.sem_extrato || item.adto_valor ? `, ${item.desc_acao ? num(item.desc_acao) : 'NULL'}, ${item.movs_conc?.length ? `'${item.movs_conc.map(m => `${num(m.seq)}:${num(m.lancto)}`).join(',')}'` : 'NULL'}, '${item.sem_extrato ? 'S' : 'N'}'` : ''}${item.adto_valor ? `, ${num(item.adto_agn)}, ${f2(item.adto_valor)}` : ''}); END;`;   // [04/12/2026] diferenca como adiantamento (sql/60)
  try {
    await megaExec(plsql);
    return (await lerLogPorToken(token)) || { status: 'X', mensagem: 'O Mega nao devolveu o resultado desta baixa. Confira os titulos antes de tentar de novo.' };
  } catch (e) {
    return (await lerLogPorToken(token).catch(() => null)) || falhaComunicacao(e, 'os titulos');
  }
}
export async function executarConc(item, ctx) {
  const token = crypto.randomUUID();
  const movs = item.movs.map(m => `${num(m.seq)}:${num(m.lancto)}`).join(';'), cbas = item.cbas.map(Number).join(',');
  try {
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_BXC_CONC('${token}', ${num(item.org)}, ${num(item.conta)}, ${ctx.usu}, '${ascii(ctx.login, 60)}', '${movs}', '${cbas}', '${ctx.origem}', '${ctx.simular ? 'S' : 'N'}', '${item.tipo_conc === 'M' ? 'M' : 'A'}'${item.janela || item.descontos?.length ? `, ${item.janela ? num(item.janela) : 'NULL'}` : ''}${item.descontos?.length ? `, '${item.descontos.map(d => `${num(d.seq)}:${num(d.lancto)}:${f2(d.valor)}`).join(';')}'` : ''}); END;`);   // [04/12/2026] restos (sql/62)
    return (await lerLogPorToken(token)) || { status: 'X', mensagem: 'O Mega nao devolveu o resultado desta conciliacao.' };
  } catch (e) { return (await lerLogPorToken(token).catch(() => null)) || falhaComunicacao(e, 'a conciliacao'); }
}
// [27/11/2026] conciliacao de cartao (sql/48): deposito da Rede com parcela 2+ de venda com taxa antecipada na 1a parcela ->
// 977 (loja -> ponte 27619, nao contabil) do ajuste + concilia os movimentos existentes contra a linha, numa transacao
export async function executarTx1(item, ctx) {
  const token = crypto.randomUUID();
  const movs = item.movs.map(m => `${num(m.seq)}:${num(m.lancto)}`).join(',');
  const docs = (item.docs || []).map(d => String(d).replace(/[^0-9A-Za-z]/g, '')).filter(Boolean).join(',');
  // [27/11/2026] taxa da Rede nunca lancada (sql/49): "seq:lancto:valor" do TITULO -> 710 classe 830 / CC 24
  const taxas = (item.taxas || []).map(t => `${num(t.seq)}:${num(t.lancto)}:${f2(t.valor)}`).join(',');
  // [07/12/2026] diferenca de centavos (sql/63): >0 banco menor (710 na Rede), <0 banco maior (711 no cliente); titulo de referencia "seq:lancto"
  const dif = Math.round(Number(item.dif || 0) * 100) / 100;
  const difTit = dif && /^\d+:\d+$/.test(String(item.dif_tit || '')) ? String(item.dif_tit) : null;
  if (dif && !difTit) return { status: 'X', mensagem: 'Diferenca de centavos sem titulo de referencia.' };
  try {
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_CBC_TX1('${token}', ${num(item.org)}, ${num(item.cba)}, ${f2(item.valor || 0)}, ${docs ? `'${ascii(docs, 400)}'` : 'NULL'}, '${movs}', ${ctx.usu}, '${ascii(ctx.login, 60)}', '${ctx.origem}', '${ctx.simular ? 'S' : 'N'}', ${taxas ? `'${taxas}'` : 'NULL'}${dif ? `, ${dif.toFixed(2)}, '${difTit}'` : ''}); END;`);
    return (await lerLogPorToken(token)) || { status: 'X', mensagem: 'O Mega nao devolveu o resultado deste ajuste.' };
  } catch (e) { return (await lerLogPorToken(token).catch(() => null)) || falhaComunicacao(e, 'o ajuste da taxa e a conciliacao'); }
}
async function executarReal(item, ctx) {
  const token = crypto.randomUUID();
  try {
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_BXC_REAL('${token}', ${num(item.org)}, ${num(item.cba)}, ${num(item.dep_id)}, ${ctx.usu}, '${ascii(ctx.login, 60)}', ${item.hist ? `'${ascii(item.hist, 400)}'` : 'NULL'}, '${ctx.origem}', '${ctx.simular ? 'S' : 'N'}'); END;`);
    return (await lerLogPorToken(token)) || { status: 'X', mensagem: 'O Mega nao devolveu o resultado deste lancamento.' };
  } catch (e) { return (await lerLogPorToken(token).catch(() => null)) || falhaComunicacao(e, 'o lancamento'); }
}

// [03/11/2026] cheque recebido devolvido (sql/38): 971 conciliada com a linha CHRD + reabre as parcelas do cheque + marca D + aviso, numa transacao
async function executarChdev(item, ctx) {
  const token = crypto.randomUUID();
  try {
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_BXC_CHDEV('${token}', ${num(item.org)}, ${num(item.cba)}, ${num(item.cheque)}, ${ctx.usu}, '${ascii(ctx.login, 60)}', '${ctx.origem}', '${ctx.simular ? 'S' : 'N'}'); END;`);
    return (await lerLogPorToken(token)) || { status: 'X', mensagem: 'O Mega nao devolveu o resultado do cheque devolvido.' };
  } catch (e) { return (await lerLogPorToken(token).catch(() => null)) || falhaComunicacao(e, 'o cheque e as parcelas'); }
}

// [28/10/2026] adiantamento de cliente (ADCLI) / a fornecedor (ADFOR) / transferencia (TRANSF) pela linha do extrato, ja conciliado (sql/35)
async function executarLanc(item, ctx) {
  const token = crypto.randomUUID();
  const n = v => (v == null || v === '' ? 'NULL' : num(v));
  try {
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_BXC_LANC('${token}', ${num(item.org)}, ${num(item.cba)}, '${item.tipo}', ${n(item.agn)}, ${n(item.cba2)}, ${n(item.classe)}, ${n(item.ccusto)}, ${ctx.usu}, '${ascii(ctx.login, 60)}', ${item.hist ? `'${ascii(item.hist, 400)}'` : 'NULL'}, '${ctx.origem}', '${ctx.simular ? 'S' : 'N'}', ${n(item.fil)}, ${n(item.fil2)}${item.valor ? `, ${f2(item.valor)}, '${item.movs_conc.map(m => `${num(m.seq)}:${num(m.lancto)}`).join(',')}'` : ''}); END;`);   // [03/11/2026] filiais escolhidas (vazio = padrao) | [04/12/2026] diferenca (sql/60)
    return (await lerLogPorToken(token)) || { status: 'X', mensagem: 'O Mega nao devolveu o resultado deste lancamento.' };
  } catch (e) { return (await lerLogPorToken(token).catch(() => null)) || falhaComunicacao(e, 'o lancamento'); }
}

// [23/11/2026] deposito em dinheiro do dia das lojas (sql/43): 712 da conta do dinheiro + concilia as N linhas, numa transacao
async function executarDepdin(item, ctx) {
  const token = crypto.randomUUID();
  try {
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_BXC_DEPDIN('${token}', ${num(item.org)}, '${item.cbas.map(Number).join(',')}', ${ctx.usu}, '${ascii(ctx.login, 60)}', '${ctx.origem}', '${ctx.simular ? 'S' : 'N'}'); END;`);
    return (await lerLogPorToken(token)) || { status: 'X', mensagem: 'O Mega nao devolveu o resultado deste deposito.' };
  } catch (e) { return (await lerLogPorToken(token).catch(() => null)) || falhaComunicacao(e, 'o deposito e a conciliacao'); }
}

// organizacao e conta das linhas informadas (nunca confiar so no corpo)
export async function orgDasLinhas(cbas) {
  const r = await megaQuery(`SELECT MIN(ORG_IN_CODIGO) ORG, MIN(AGN_IN_CODIGO) CTA, MAX(AGN_IN_CODIGO) CTA2, COUNT(*) N, SUM(CBA_RE_VALOR) VL FROM MEGA.FIN_CONCILIACAO WHERE CBA_IN_SEQUENCIA IN (${cbas.map(Number).join(',')})`);
  const x = r[0] || {};
  if (num(x.N) !== cbas.length) throw Object.assign(new Error('Linha do extrato nao encontrada no Mega'), { statusCode: 400 });
  if (num(x.CTA) !== num(x.CTA2)) throw Object.assign(new Error('Linhas do extrato de contas diferentes'), { statusCode: 400 });
  return { org: num(x.ORG), conta: num(x.CTA), valor: r2(x.VL) };
}

// encargos esperados hoje para os titulos de um item (recalculo no servidor, mesma funcao do motor)
async function esperadoDosTitulos(tipo, titulos, valorBanco, data, P) {
  if (!titulos.length) return [];
  const chaves = titulos.map(t => `(M.MOV_SEQ_IN_CODIGO = ${num(t.seq)} AND M.MOV_IN_NUMLANCTO = ${num(t.lancto)})`).join(' OR ');
  const C = tipo === 'P' ? { tab: 'MEGA.FIN_CONTASPAGAR', pre: 'CPA' } : { tab: 'MEGA.FIN_CONTASRECEBER', pre: 'CRE' };
  const rows = await megaQuery(`
    SELECT M.MOV_SEQ_IN_CODIGO SEQ, M.MOV_IN_NUMLANCTO LANC, NVL(M.MOV_RE_SALDOCPACRE,0) SALDO, TO_CHAR(NVL(M.MOV_DT_PRORROGADO,M.MOV_DT_VENCTO),'YYYY-MM-DD') VENC,
           NVL(C.${C.pre}_RE_PERCJUROSEFET,0) PJUR, NVL(C.${C.pre}_RE_PERCMULTAEFET,0) PMUL, NVL(C.${C.pre}_RE_PERCDESCEFET,0) PDESC, TO_CHAR(C.${C.pre}_DT_DTBASEDESC,'YYYY-MM-DD') DTDESC, NVL(C.${C.pre}_RE_VRDESCCONDEFET,0) VDESC
      FROM MEGA.FIN_MOVIMENTO M, ${C.tab} C
     WHERE M.MOV_TAB_IN_CODIGO = 352 AND (${chaves})
       AND C.ORG_IN_CODIGO = M.ORG_IN_CODIGO AND C.MOV_TAB_IN_CODIGO = M.MOV_TAB_IN_CODIGO AND C.MOV_SEQ_IN_CODIGO = M.MOV_SEQ_IN_CODIGO AND C.MOV_IN_NUMLANCTO = M.MOV_IN_NUMLANCTO`);
  return titulos.map(t => {
    const r = rows.find(x => num(x.SEQ) === num(t.seq) && num(x.LANC) === num(t.lancto));
    if (!r) return { ...t, esperado: null };
    const base = { saldo: r2(r.SALDO), venc: r.VENC, pjur: num(r.PJUR), pmul: num(r.PMUL), pdesc: num(r.PDESC), dtdesc: r.DTDESC || null, vdesc: num(r.VDESC) };
    // 1 titulo: o valor do banco inteiro fecha com ele; varios: cada um pelo saldo (sem encargos)
    const esperado = titulos.length === 1 ? calcEncargos(tipo, base, valorBanco, data, P) : { valor: base.saldo, juros: 0, multa: 0, desconto: 0 };
    return { ...t, saldo: base.saldo, esperado };
  });
}
const difere = (a, b) => Math.abs(num(a) - num(b)) > 0.01;

// ---------------------------------------------------------------------------------------------------- robo
export async function rodarRobo(app, disparo = 'agendado') {
  const P = await params();
  const resumo = { disparo, contas: 0, executados: 0, recusados: 0, pulados: 0, detalhes: [] };
  if (!P.roboAtivo || P.usuRobo <= 0) { resumo.motivo = !P.roboAtivo ? 'Robo desligado (BXC_ROBO_ATIVO = 0)' : 'Usuario do robo nao definido (BXC_USU_ROBO)'; return resumo; }
  const contas = await megaQuery(`SELECT AGN_IN_CODIGO AGN, CTA_RE_TETO_ROBO TETO FROM MEGA.CCS_TB_GFIN_BXC_CONTA WHERE CTA_CH_ATIVA = 'S' AND CTA_CH_ROBO = 'S'`);
  const ctx = { usu: P.usuRobo, login: 'ROBO BXC', origem: 'R', simular: false };
  for (const c of contas) {
    resumo.contas++;
    const teto = Math.min(P.tetoRobo, c.TETO ? num(c.TETO) : Infinity);
    let m;
    try { m = await motor(num(c.AGN), { ini: addDias(isoHoje(), -30) }); } catch (e) { resumo.detalhes.push({ conta: num(c.AGN), erro: String(e.message || e).slice(0, 200) }); continue; }
    for (const it of m.itens) {
      let r = null;
      if (it.situacao === 'pronto' && it.confianca === 'alta' && it.valor_banco <= teto && it.titulos.length) {
        if (P.exigeComprov && it.valor_banco >= P.comprovAcima && ['PIX', 'DOCTEDP', 'DOCTEDR'].includes(it.tpd_fin)) { resumo.pulados++; continue; }   // exige comprovante: fica para a tela
        r = await executarBaixa({ tipo: it.tipo, org: it.org, conta: m.conta.agn_id, data: it.data, tpd_fin: it.tpd_fin, doc_fin: it.doc_fin, hist: `ROBO: ${it.motivo}`, cbas: it.linhas.map(l => l.cba), titulos: it.titulos, arquivo: it.linhas[0]?.arquivo }, ctx);
      } else if (it.situacao === 'real' && it.depara?.auto && it.depara.classe && (!it.depara.teto || it.valor_banco <= it.depara.teto)) {
        r = await executarReal({ org: it.org, cba: it.linhas[0].cba, dep_id: it.depara.id }, ctx);
      } else if (it.situacao === 'conciliar' && it.confianca === 'alta') {
        r = await executarConc({ org: it.org, conta: m.conta.agn_id, movs: it.movs, cbas: it.linhas.map(l => l.cba) }, ctx);
      } else { resumo.pulados++; continue; }
      if (r.status === 'B') resumo.executados++; else resumo.recusados++;
      resumo.detalhes.push({ conta: m.conta.agn_id, item: it.id, situacao: it.situacao, valor: it.valor_banco, status: r.status, log_id: r.log_id || null, mensagem: r.mensagem || '' });
    }
  }
  app.log.info({ bxc: 'robo', ...resumo, detalhes: undefined }, 'robo do Baixar e conciliar');
  return resumo;
}

// [03/11/2026] ROBO DO CHEQUE DEVOLVIDO: nas contas marcadas (CTA_CH_AUTO_CHD = 'S'), cada linha CHRD a partir de BXC_CHD_DESDE que casa com UM
// cheque e cabe no BXC_CHD_TETO vira 971 + parcelas reabertas (CCS_P_GFIN_BXC_CHDEV), em nome de BXC_CHD_USU, origem R. Desligado = nada.
export async function rodarChdev(app, disparo = 'agendado') {
  const P = await params();
  const resumo = { disparo, contas: 0, executados: 0, recusados: 0, pulados: 0, detalhes: [] };
  if (!P.chd.ativo || P.chd.usu <= 0) { resumo.motivo = !P.chd.ativo ? 'Robo do cheque devolvido desligado (BXC_CHD_ATIVO = 0)' : 'Usuario do cheque devolvido nao definido (BXC_CHD_USU)'; return resumo; }
  const contas = await megaQuery(`SELECT AGN_IN_CODIGO AGN FROM MEGA.CCS_TB_GFIN_BXC_CONTA WHERE CTA_CH_ATIVA = 'S' AND CTA_CH_AUTO_CHD = 'S'`);
  const ctx = { usu: P.chd.usu, login: 'ROBO CHEQUE DEVOLVIDO', origem: 'R', simular: false };
  for (const c of contas) {
    const agn = num(c.AGN);
    resumo.contas++;
    let m;
    try { m = await motor(agn, { ini: P.chd.desde > addDias(isoHoje(), -60) ? P.chd.desde : addDias(isoHoje(), -60), tpd: 'CHRD' }); } catch (e) { resumo.detalhes.push({ conta: agn, erro: String(e.message || e).slice(0, 200) }); continue; }
    for (const it of m.itens.filter(i => i.chdev)) {
      if (!chdevTratavel(it, P)) { resumo.pulados++; continue; }
      const r = await executarChdev({ org: it.org, cba: it.linhas[0].cba, cheque: it.chdev.cheque.seq }, ctx);
      if (r.status === 'B') resumo.executados++; else resumo.recusados++;
      resumo.detalhes.push({ conta: agn, item: it.id, valor: it.valor_banco, status: r.status, log_id: r.log_id || null, mensagem: r.mensagem || '' });
    }
  }
  if (resumo.detalhes.length) app?.log?.info({ bxc: 'chdev', ...resumo }, 'robo do cheque devolvido');
  return resumo;
}

// [29/10/2026] ROBO DA COBRANCA: concilia sozinho o dia de cobranca fechado no centavo (lotesCobranca) das contas marcadas (CTA_CH_AUTO_COB = 'S'),
// em nome do usuario BXC_USU_COB, origem R. Roda a cada 5 min e logo depois de importar extrato pelo portal: fecha o par qualquer que seja a peca
// que chegou por ultimo (retorno no Mega ou extrato). Independe do BXC_ROBO_ATIVO (robo geral, que baixa titulos). Aparece em "Feitas hoje" com Desfazer.
export async function rodarCobranca(app, disparo = 'agendado', opc = {}) {
  const P = await params();
  const resumo = { disparo, contas: 0, executados: 0, recusados: 0, detalhes: [] };
  if ((!P.autoCob && !opc.simular) || P.usuCob <= 0) { resumo.motivo = !P.autoCob ? 'Cobranca automatica desligada (BXC_AUTO_COB = 0)' : 'Usuario da cobranca automatica nao definido (BXC_USU_COB)'; return resumo; }
  const contas = await megaQuery(`SELECT AGN_IN_CODIGO AGN FROM MEGA.CCS_TB_GFIN_BXC_CONTA WHERE CTA_CH_ATIVA = 'S' AND CTA_CH_AUTO_COB = 'S' ${opc.conta ? `AND AGN_IN_CODIGO = ${num(opc.conta)}` : ''}`);
  const ctx = { usu: P.usuCob, login: 'MEGA (robo da cobranca)', origem: 'R', simular: !!opc.simular };
  const fim = opc.fim || isoHoje(), ini = opc.ini || addDias(fim, -30);
  for (const c of contas) {
    const agn = num(c.AGN);
    resumo.contas++;
    try {
      const linhas = await linhasPendentes(agn, ini, fim, {});
      if (!linhas.some(l => linhaCob(l) || linhaQrs(l))) continue;
      for (const g of lotesCobranca(linhas, await baixasCobAbertas(agn, ini, fim))) {
        const r = await executarConc({ org: g.linhas[0].org, conta: agn, movs: g.movs, cbas: g.linhas.map(l => l.cba) }, ctx);
        if (r.status === 'B' || (ctx.simular && r.status === 'S')) resumo.executados++; else resumo.recusados++;
        resumo.detalhes.push({ conta: agn, dia: g.dia, linhas: g.linhas.length, baixas: g.movs.length, valor: r2(cents(g.linhas) / 100), status: r.status, log_id: r.log_id || null, mensagem: r.mensagem || '' });
      }
    } catch (e) { resumo.detalhes.push({ conta: agn, erro: String(e.message || e).slice(0, 200) }); }
  }
  if (resumo.detalhes.length) app?.log?.info({ bxc: 'cobranca', ...resumo }, 'robo da cobranca');
  return resumo;
}

// ---------------------------------------------------------------------------------------------------- rotas
export default async function baixarConciliarRoutes(app) {
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 } });
  const podeOperar = async (req, reply) => {
    if (!temModulo(req.user, MOD_OPERA)) return reply.code(403).send({ error: 'sem_modulo', message: 'Seu usuario nao tem o modulo Baixas/Conciliacao.' });
    if (!Number.isInteger(Number(req.user?.sub)) || Number(req.user.sub) <= 0) return reply.code(403).send({ error: 'sem_usuario_mega', message: 'Sessao sem usuario do Mega. Entre de novo.' });
  };
  const podeLiberar = async (req, reply) => { if (!temModulo(req.user, MOD_ENCARGOS)) return reply.code(403).send({ error: 'sem_modulo', message: 'Liberar encargos exige o modulo Liberacao de Encargos.' }); };
  // [11/12/2026 - RONALDO FAJAN] admin do Gestor (perm 'A') OU administrador deste modulo vindo do Portal de Dados (admMods, tela gfin_bxc_config)
  const soAdmin = async (req, reply) => { if (!isAdmin(req.user) && !(req.user?.admMods || []).includes(MOD_OPERA)) return reply.code(403).send({ error: 'so_admin', message: 'Somente administrador.' }); };
  const ctxDe = (req, simular) => ({ usu: Number(req.user.sub), login: req.user.login || req.user.nome || '', origem: 'T', simular: !!simular });
  const auth = { preHandler: [app.authenticate] };
  const opera = { preHandler: [app.authenticate, podeOperar] };
  const libera = { preHandler: [app.authenticate, podeLiberar] };
  const admin = { preHandler: [app.authenticate, soAdmin] };

  // -------- contas no escopo
  app.get('/bxc/contas', auth, async () => {
    const rows = await megaQuery(`
      SELECT K.AGN_IN_CODIGO AGN, K.FIL_IN_CODIGO FIL, K.CTA_CH_ATIVA ATIVA, K.CTA_CH_ROBO ROBO, K.CTA_RE_TETO_ROBO TETO, K.CTA_IN_AGN_BANCO AGN_BANCO,
             (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = K.AGN_IN_CODIGO) NOME,
             (SELECT MAX(C.BAN_IN_NUMERO) FROM MEGA.GLO_CONTASFIN C WHERE C.AGN_TAB_IN_CODIGO = 53 AND C.AGN_IN_CODIGO = K.AGN_IN_CODIGO AND C.AGN_TAU_ST_CODIGO = 'N') BANCO,
             (SELECT COUNT(*) FROM MEGA.FIN_CONCILIACAO B WHERE B.AGN_IN_CODIGO = K.AGN_IN_CODIGO AND NVL(B.CBA_CH_STATUS,'N') <> 'S' AND B.CON_IN_SEQUENCIAL IS NULL AND B.CBA_DT_DATA >= TRUNC(SYSDATE) - 90
                 AND NOT EXISTS (SELECT 1 FROM MEGA.CCS_TB_GFIN_BXC_IGNORA I WHERE I.CBA_IN_SEQUENCIA = B.CBA_IN_SEQUENCIA)) PENDENTES,
             (SELECT TO_CHAR(MAX(B.CBA_DT_DATA),'YYYY-MM-DD') FROM MEGA.FIN_CONCILIACAO B WHERE B.AGN_IN_CODIGO = K.AGN_IN_CODIGO) ULTIMA, NVL(K.CTA_CH_LOJA,'N') LOJA
        FROM MEGA.CCS_TB_GFIN_BXC_CONTA K ORDER BY K.CTA_CH_ATIVA DESC, K.FIL_IN_CODIGO, K.AGN_IN_CODIGO`);
    return { contas: rows.map(r => ({ agn_id: num(r.AGN), nome: r.NOME || '', banco: r.BANCO ? num(r.BANCO) : null, fil_id: num(r.FIL), ativa: r.ATIVA === 'S', robo: r.ROBO === 'S', teto_robo: r.TETO ? num(r.TETO) : null,
      agn_banco: r.AGN_BANCO ? num(r.AGN_BANCO) : null, pendentes: num(r.PENDENTES), ultima_linha: r.ULTIMA || '', loja: r.LOJA === 'S' })) };
  });

  // -------- o motor
  app.get('/bxc/pendentes', auth, async (req) => {
    const q = req.query || {};
    const conta = num(q.conta);
    if (!conta) { const e = new Error('conta e obrigatoria'); e.statusCode = 400; throw e; }
    return motor(conta, { tipo: ['P', 'R'].includes(q.tipo) ? q.tipo : null, forma: q.forma ? String(q.forma).slice(0, 40) : null, tpd: q.tpd ? String(q.tpd).slice(0, 10) : null, ini: q.ini, fim: q.fim, busca: q.busca ? String(q.busca).slice(0, 60) : null });
  });

  // -------- baixar e conciliar (um item por vez: cada um e uma transacao no Mega)
  // [28/10/2026] busca manual de titulos (painel "Buscar no contas a pagar/receber" do item)
  app.get('/bxc/titulos', auth, async (req, reply) => {
    const q = req.query || {}, tipo = q.tipo === 'R' ? 'R' : 'P', org = num(q.org);
    const lanctos = String(q.lanctos || '').split(',').map(num).filter(Boolean).slice(0, 60);
    if (!org) return reply.code(400).send({ error: 'org', message: 'Informe a empresa (org) da linha do extrato.' });
    if (!lanctos.length) {
      if (!ehData(q.venc_ini) || !ehData(q.venc_fim) || q.venc_fim < q.venc_ini) return reply.code(400).send({ error: 'periodo', message: 'Informe o vencimento de/ate.' });
      // [03/11/2026] o limite so vale sem filtro: com documento ou cliente a consulta ja e leve (titulo de 2012 achado pelo numero)
      const filtrado = String(q.doc || '').trim().length >= 2 || String(q.nome || '').trim().length >= 3;
      if (!filtrado && dias(q.venc_fim, q.venc_ini) > 120) return reply.code(400).send({ error: 'periodo', message: 'Periodo de vencimento de no maximo 120 dias sem filtro: informe o documento ou o cliente para buscar em qualquer periodo.' });
    }
    const valor = x => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
    // [30/11/2026] com a conta e a data da linha (tela de busca), devolve tambem os lancamentos ja baixados e nao conciliados (so conciliar)
    const comBaixados = !lanctos.length && num(q.conta) > 0 && ehData(q.data);
    const [r, baixados] = await Promise.all([
      buscarTitulos({ tipo, org, lanctos, venc_ini: q.venc_ini, venc_fim: q.venc_fim, nome: q.nome, doc: q.doc, fil: num(q.fil) || null, vmin: valor(q.vmin), vmax: valor(q.vmax) }),
      comBaixados ? buscarBaixados({ tipo, org, conta: num(q.conta), data: q.data, nome: q.nome, doc: q.doc, fil: num(q.fil) || null }) : null,
    ]);
    return baixados ? { ...r, baixados } : r;
  });

  // [28/10/2026] cliente (C) ou fornecedor (F) para o adiantamento pelo extrato: nome, fantasia ou CNPJ, ate 30. So leitura.
  app.get('/bxc/agentes', auth, async (req, reply) => {
    const q = req.query || {}, tau = q.tau === 'F' ? 'F' : 'C';
    const nome = ascii(q.busca, 60).toUpperCase().trim(), dig = String(q.busca || '').replace(/\D/g, '');
    if (nome.length < 3 && dig.length < 3) return reply.code(400).send({ error: 'busca', message: 'Digite ao menos 3 letras do nome ou numeros do CNPJ.' });
    const cond = [`${SEM_ACENTO('A.AGN_ST_NOME')} LIKE '%${nome}%'`, `${SEM_ACENTO('A.AGN_ST_FANTASIA')} LIKE '%${nome}%'`];
    if (dig.length >= 3) cond.push(`REGEXP_REPLACE(A.AGN_ST_CGC,'[^0-9]','') LIKE '${dig}%'`);
    if (/^\d+$/.test(String(q.busca || '').trim())) cond.push(`A.AGN_IN_CODIGO = ${num(q.busca)}`);
    const rows = await megaQuery(`SELECT * FROM (SELECT A.AGN_IN_CODIGO AGN, SUBSTR(A.AGN_ST_NOME,1,60) NOME, SUBSTR(NVL(A.AGN_ST_FANTASIA,''),1,40) FANT, A.AGN_ST_CGC CGC
      FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND (${cond.join(' OR ')})
       AND EXISTS (SELECT 1 FROM MEGA.GLO_AGENTES_ID I WHERE I.AGN_TAB_IN_CODIGO = 53 AND I.AGN_IN_CODIGO = A.AGN_IN_CODIGO AND I.AGN_TAU_ST_CODIGO = '${tau}')
     ORDER BY A.AGN_ST_NOME) WHERE ROWNUM <= 30`);
    return { agentes: rows.map(r => ({ agn: num(r.AGN), nome: (r.NOME || '').trim(), fantasia: (r.FANT || '').trim(), cnpj: (r.CGC || '').trim() })) };
  });

  app.post('/bxc/executar', {
    ...opera, schema: { body: { type: 'object', required: ['itens'], properties: {
      simular: { type: 'boolean' }, arquivo: { type: 'string', maxLength: 200 },
      itens: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', required: ['tipo', 'cbas', 'titulos', 'data'], properties: {
        ref: { type: 'string', maxLength: 40 }, tipo: { type: 'string', enum: ['P', 'R'] }, conta: { type: 'integer' }, org: { type: 'integer' }, data: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        tpd_fin: { type: 'string', maxLength: 10 }, doc_fin: { type: 'string', maxLength: 30 }, hist: { type: 'string', maxLength: 400 }, comp_id: { type: 'integer' },
        adto_agn: { type: 'integer', minimum: 1 }, adto_valor: { type: 'number', exclusiveMinimum: 0 },   // [04/12/2026] "Lancar Diferenca Adto" (sql/60)
        desc_acao: { type: 'integer', enum: [608] },   // [04/12/2026] "Lancar Diferenca Desconto" (sql/61): banco menor que os titulos ate 0,99
        cbas: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'integer', minimum: 1 } },
        titulos: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', required: ['seq', 'lancto', 'valor'], properties: {   // [12/11/2026] 30 -> 100, igual a CCS_P_GFIN_BXC_X
          seq: { type: 'integer' }, lancto: { type: 'integer' }, valor: { type: 'number' }, juros: { type: 'number' }, multa: { type: 'number' }, desconto: { type: 'number' }, ped_id: { type: 'integer' } } } } } } } } } }
  }, async (req) => {
    const simular = req.body.simular === true, P = await params(), ctx = ctxDe(req, simular), liberaDireto = temModulo(req.user, MOD_ENCARGOS);
    const resultados = [];
    for (const it of req.body.itens) {
      let r;
      try {
        const li = await orgDasLinhas(it.cbas);
        if (it.conta && num(it.conta) !== li.conta) throw Object.assign(new Error('Linhas do extrato nao sao da conta informada'), { statusCode: 400 });
        const titulos = it.titulos.map(t => ({ seq: num(t.seq), lancto: num(t.lancto), valor: r2(t.valor), juros: r2(t.juros), multa: r2(it.tipo === 'P' ? 0 : t.multa), desconto: r2(t.desconto), ped_id: t.ped_id ? num(t.ped_id) : null }));
        if (it.tipo === 'P') titulos.forEach((t, i) => { t.juros = r2(t.juros + r2(it.titulos[i].multa || 0)); });  // pagar: multa vira juros
        // encargos: o que o usuario mandou x o que a regra do titulo calcula hoje
        // [04/12/2026] "Lancar Diferenca Adto": a sobra do banco vira adiantamento de cliente (sql/60), nao juros: os encargos sao conferidos contra banco - adiantamento
        const adto = it.adto_valor ? r2(it.adto_valor) : 0;
        if (adto && (it.tipo !== 'R' || !it.adto_agn)) throw Object.assign(new Error('Diferenca como adiantamento so no contas a receber e com o cliente informado.'), { statusCode: 400 });
        // [04/12/2026] "Lancar Diferenca Desconto" (sql/61): desconto 608 ate 0,99 no total, sem juros/multa; dispensa a liberacao de encargos (regra do Alexandre)
        const desc608 = it.desc_acao === 608;
        if (desc608) {
          const td = r2(titulos.reduce((s2, t) => s2 + t.desconto, 0));
          if (it.tipo !== 'R' || adto || td <= 0 || td > 0.99 || titulos.some(t => t.juros || t.multa)) throw Object.assign(new Error('Desconto da diferenca: so contas a receber, ate R$ 0,99 no total, sem juros/multa e sem adiantamento.'), { statusCode: 400 });
        }
        const conf = desc608 ? [] : await esperadoDosTitulos(it.tipo, titulos, r2(li.valor - adto), it.data, P);
        // [10/11/2026 - Alexandre Carvalho] titulo com pedido de liberacao: confere o pedido SEMPRE (antes so quando os encargos
        // diferiam da regra — juros 0 enviado com um pedido de juros 99,56 passava e o pedido era consumido sem o juros).
        for (const t of conf) {
          if (t.ped_id) {
            const ped = (await megaQuery(`SELECT PED_CH_STATUS ST, PED_RE_JUROS_PED J, PED_RE_MULTA_PED M, PED_RE_DESC_PED D FROM MEGA.CCS_TB_GFIN_BXC_PEDIDO WHERE PED_IN_CODIGO = ${t.ped_id} AND MOV_SEQ_IN_CODIGO = ${t.seq} AND MOV_IN_NUMLANCTO = ${t.lancto}`))[0];
            if (!ped || ped.ST !== 'L') throw Object.assign(new Error(`Titulo ${t.lancto}: pedido de liberacao ${!ped ? 'nao encontrado' : ped.ST === 'P' ? 'ainda pendente' : ped.ST === 'N' ? 'negado' : 'ja usado'}.`), { statusCode: 409 });
            const pJ = it.tipo === 'P' ? r2(num(ped.J) + num(ped.M)) : r2(ped.J), pM = it.tipo === 'P' ? 0 : r2(ped.M);   // pagar: multa vira juros
            if (difere(t.juros, pJ) || difere(t.multa, pM) || difere(t.desconto, ped.D)) throw Object.assign(new Error(`Titulo ${t.lancto}: encargos diferentes dos liberados (juros ${f2(pJ)}, multa ${f2(pM)}, desconto ${f2(ped.D)}). Recarregue a tela e baixe de novo.`), { statusCode: 409 });
            continue;
          }
          const alterou = !t.esperado || difere(t.juros, t.esperado.juros) || difere(t.multa, t.esperado.multa) || difere(t.desconto, t.esperado.desconto);
          if (!alterou || liberaDireto) continue;
          throw Object.assign(new Error(`Titulo ${t.lancto}: encargos diferentes da regra. Peca a liberacao de encargos antes de baixar.`), { statusCode: 409 });
        }
        if (P.exigeComprov && !simular && li.valor >= P.comprovAcima && ['PIX', 'DOCTEDP', 'DOCTEDR'].includes(it.tpd_fin) && !it.comp_id) throw Object.assign(new Error('Comprovante obrigatorio para PIX/TED deste valor.'), { statusCode: 409 });
        r = await executarBaixa({ tipo: it.tipo, org: li.org, conta: li.conta, data: it.data, tpd_fin: it.tpd_fin || (it.tipo === 'P' ? 'PGTOM' : 'DEPR'), doc_fin: it.doc_fin || `EXT${it.cbas[0]}`, hist: it.hist || '', cbas: it.cbas, titulos, arquivo: req.body.arquivo || '', comp_id: it.comp_id, adto_agn: adto ? num(it.adto_agn) : null, adto_valor: adto || null, desc_acao: desc608 ? 608 : null }, ctx);
        if (r.status === 'B') {
          for (const t of titulos.filter(x => x.ped_id)) await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_BXC_PEDIDO SET PED_CH_STATUS = 'U', LOG_IN_CODIGO = ${r.log_id} WHERE PED_IN_CODIGO = ${t.ped_id} AND PED_CH_STATUS = 'L'; COMMIT; END;`).catch(() => {});
          if (it.comp_id) await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_BXC_COMPROV SET LOG_IN_CODIGO = ${r.log_id} WHERE COMP_IN_CODIGO = ${num(it.comp_id)}; COMMIT; END;`).catch(() => {});
        }
      } catch (e) { r = { status: 'X', mensagem: String(e.message || e).slice(0, 300) }; }
      req.log.info({ gfin: 'bxc_executar', simular, usu: ctx.usu, ref: it.ref, status: r.status, msg: r.mensagem }, 'baixar e conciliar');
      resultados.push({ ref: it.ref || '', ...r });
    }
    return { simular, resultados };
  });

  app.post('/bxc/conciliar', {
    ...opera, schema: { body: { type: 'object', required: ['itens'], properties: { simular: { type: 'boolean' },
      itens: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', required: ['movs', 'cbas'], properties: { ref: { type: 'string', maxLength: 40 }, conta: { type: 'integer' },
        movs: { type: 'array', minItems: 1, maxItems: 60, items: { type: 'object', required: ['seq', 'lancto'], properties: { seq: { type: 'integer' }, lancto: { type: 'integer' } } } },
        cbas: { type: 'array', minItems: 1, maxItems: 60, items: { type: 'integer', minimum: 1 } },
        // [04/12/2026] conta de loja: restos ate 0,99 das notas dos lancamentos marcados -> desconto 608 junto (sql/62)
        descontos: { type: 'array', maxItems: 50, items: { type: 'object', required: ['seq', 'lancto', 'valor'], properties: { seq: { type: 'integer' }, lancto: { type: 'integer' }, valor: { type: 'number', exclusiveMinimum: 0, maximum: 0.99 } } } } } } } } } }
  }, async (req) => {
    const ctx = ctxDe(req, req.body.simular === true), resultados = [];
    for (const it of req.body.itens) {
      let r;
      try { const li = await orgDasLinhas(it.cbas); r = await executarConc({ org: li.org, conta: li.conta, movs: it.movs, cbas: it.cbas, descontos: it.descontos }, ctx); }
      catch (e) { r = { status: 'X', mensagem: String(e.message || e).slice(0, 300) }; }
      req.log.info({ gfin: 'bxc_conciliar', usu: ctx.usu, ref: it.ref, status: r.status, msg: r.mensagem }, 'conciliar lote');
      resultados.push({ ref: it.ref || '', ...r });
    }
    return { simular: ctx.simular, resultados };
  });

  app.post('/bxc/real', {
    ...opera, schema: { body: { type: 'object', required: ['itens'], properties: { simular: { type: 'boolean' },
      itens: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', required: ['cba', 'dep_id'], properties: { ref: { type: 'string', maxLength: 40 }, cba: { type: 'integer', minimum: 1 }, dep_id: { type: 'integer', minimum: 1 }, hist: { type: 'string', maxLength: 400 } } } } } } }
  }, async (req) => {
    const ctx = ctxDe(req, req.body.simular === true), resultados = [];
    for (const it of req.body.itens) {
      let r;
      try { const li = await orgDasLinhas([it.cba]); r = await executarReal({ org: li.org, cba: it.cba, dep_id: it.dep_id, hist: it.hist }, ctx); }
      catch (e) { r = { status: 'X', mensagem: String(e.message || e).slice(0, 300) }; }
      req.log.info({ gfin: 'bxc_real', usu: ctx.usu, ref: it.ref, status: r.status, msg: r.mensagem }, 'movimento real');
      resultados.push({ ref: it.ref || '', ...r });
    }
    return { simular: ctx.simular, resultados };
  });

  // [03/11/2026] cheque recebido devolvido: "Tratar devolucao" (ou Simular) no card informativo da linha CHRD
  app.post('/bxc/chdev', {
    ...opera, schema: { body: { type: 'object', required: ['itens'], properties: { simular: { type: 'boolean' },
      itens: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', required: ['cba', 'cheque'], properties: { ref: { type: 'string', maxLength: 40 }, cba: { type: 'integer', minimum: 1 }, cheque: { type: 'integer', minimum: 1 } } } } } } }
  }, async (req) => {
    const ctx = ctxDe(req, req.body.simular === true), resultados = [];
    for (const it of req.body.itens) {
      let r;
      try { const li = await orgDasLinhas([it.cba]); r = await executarChdev({ org: li.org, cba: it.cba, cheque: it.cheque }, ctx); }
      catch (e) { r = { status: 'X', mensagem: String(e.message || e).slice(0, 300) }; }
      req.log.info({ gfin: 'bxc_chdev', usu: ctx.usu, ref: it.ref, cba: it.cba, cheque: it.cheque, status: r.status, msg: r.mensagem }, 'cheque devolvido');
      resultados.push({ ref: it.ref || '', ...r });
    }
    return { simular: ctx.simular, resultados };
  });

  // [03/11/2026] regras da recuperacao de despesas (711): lista (todos) e grava/exclui (admin)
  app.get('/bxc/recdesp-regras', auth, async () => ({ itens: await regrasRecDesp() }));
  app.post('/bxc/recdesp-regras', { ...admin, schema: { body: { type: 'object', required: ['hist_like', 'classe', 'ccusto'], properties: { id: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, hist_like: { type: 'string', minLength: 2, maxLength: 60 },
    classe: { type: 'integer', minimum: 1 }, ccusto: { type: 'integer', minimum: 1 }, agn: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] }, descricao: { type: 'string', maxLength: 120 }, ativo: { type: 'boolean' } } } } }, async (req) => {
    const b = req.body, ctx = ctxDe(req), h = ascii(b.hist_like, 60).toUpperCase(), d = ascii(b.descricao || '', 120), at = b.ativo === false ? 'N' : 'S', agn = b.agn ? num(b.agn) : 'NULL';
    if (b.id) await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_BXC_RECDESP_REGRA SET REG_ST_HIST_LIKE = '${h}', CLA_IN_REDUZIDO = ${num(b.classe)}, CCF_IN_REDUZIDO = ${num(b.ccusto)}, AGN_IN_CODIGO = ${agn}, REG_ST_DESCRICAO = '${d}', REG_CH_ATIVO = '${at}', REG_DT_ALTERACAO = SYSDATE, REG_IN_USU = ${ctx.usu}, REG_ST_USU = '${ascii(ctx.login, 60)}' WHERE REG_IN_CODIGO = ${num(b.id)}; COMMIT; END;`);
    else await megaExec(`BEGIN INSERT INTO MEGA.CCS_TB_GFIN_BXC_RECDESP_REGRA (REG_IN_CODIGO, REG_ST_HIST_LIKE, CLA_IN_REDUZIDO, CCF_IN_REDUZIDO, AGN_IN_CODIGO, REG_ST_DESCRICAO, REG_CH_ATIVO, REG_IN_USU, REG_ST_USU) VALUES (MEGA.CCS_SEQ_GFIN_BXC_RECDESP_REGRA.NEXTVAL, '${h}', ${num(b.classe)}, ${num(b.ccusto)}, ${agn}, '${d}', '${at}', ${ctx.usu}, '${ascii(ctx.login, 60)}'); COMMIT; END;`);
    req.log.info({ gfin: 'bxc_recdesp_regra', usu: ctx.usu, id: b.id || null, hist: h }, 'regra de recuperacao salva');
    return { itens: await regrasRecDesp() };
  });
  app.delete('/bxc/recdesp-regras/:id', admin, async (req) => { await megaExec(`BEGIN DELETE FROM MEGA.CCS_TB_GFIN_BXC_RECDESP_REGRA WHERE REG_IN_CODIGO = ${num(req.params.id)}; COMMIT; END;`); return { itens: await regrasRecDesp() }; });

  // [03/11/2026] contas bancarias da ORGANIZACAO (as do escopo e as que so tem movimento na org no ultimo ano, ex.: 21724 da filial 402):
  //    a outra ponta da transferencia nem sempre esta cadastrada no Gestor. Filial = a mais usada da conta na org.
  app.get('/bxc/contas-org', auth, async (req) => {
    const org = num(req.query.org);
    if (!org) return { contas: [] };
    const rows = await megaQuery(`SELECT X.AGN AGN, X.FIL FIL, (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = X.AGN) NOME, (SELECT MAX(K.CTA_CH_ATIVA) FROM MEGA.CCS_TB_GFIN_BXC_CONTA K WHERE K.AGN_IN_CODIGO = X.AGN) ESC FROM (SELECT M.AGN_IN_CODIGO AGN, STATS_MODE(M.FIL_IN_CODIGO) FIL FROM MEGA.FIN_MOVIMENTO M, MEGA.GLO_CONTASFIN C WHERE M.ORG_IN_CODIGO = ${org} AND M.AGN_TAU_ST_CODIGO = 'N' AND M.MOV_DT_DATADOCTO >= TRUNC(SYSDATE) - 365 AND C.AGN_TAB_IN_CODIGO = 53 AND C.AGN_IN_CODIGO = M.AGN_IN_CODIGO AND C.AGN_TAU_ST_CODIGO = 'N' AND NVL(C.BAN_IN_NUMERO, 999) <> 999 GROUP BY M.AGN_IN_CODIGO) X ORDER BY 3`);
    return { contas: rows.map(r => ({ agn_id: num(r.AGN), nome: r.NOME || '', fil_id: r.FIL ? num(r.FIL) : null, escopo: r.ESC === 'S' })) };
  });

  // [03/11/2026] filiais da organizacao (a mesma conta atende varias filiais: a tela escolhe a de cada lado da transferencia)
  app.get('/bxc/filiais', auth, async (req) => {
    const org = num(req.query.org);
    if (!org) return { filiais: [] };
    const rows = await megaQuery(`SELECT A.AGN_IN_CODIGO FIL, SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME),1,50) NOME FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.PAI_AGN_TAB_IN_CODIGO = 53 AND A.PAI_AGN_IN_CODIGO = ${org} ORDER BY 1`);
    return { filiais: rows.map(r => ({ fil: num(r.FIL), nome: r.NOME || '' })) };
  });

  // [28/10/2026] lancamento pelo extrato: adiantamento de cliente / a fornecedor / transferencia entre contas (flag da tela)
  app.post('/bxc/lancar', {
    ...opera, schema: { body: { type: 'object', required: ['itens'], properties: { simular: { type: 'boolean' },
      itens: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', required: ['cba', 'tipo', 'agn'], properties: { ref: { type: 'string', maxLength: 40 }, cba: { type: 'integer', minimum: 1 },
        tipo: { type: 'string', enum: ['ADCLI', 'ADFOR', 'TRANSF', 'ADCLIIND', 'RECDESP'] }, agn: { type: 'integer', minimum: 1 }, cba2: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
        classe: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] }, ccusto: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] }, hist: { type: 'string', maxLength: 400 },
        fil: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] }, fil2: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
        // [04/12/2026] "Lancar Diferenca Adto" na conta de loja (sql/60): adiantamento so da diferenca, conciliado junto com os lancamentos marcados
        valor: { type: 'number', exclusiveMinimum: 0 }, movs_conc: { type: 'array', maxItems: 100, items: { type: 'object', required: ['seq', 'lancto'], properties: { seq: { type: 'integer' }, lancto: { type: 'integer' } } } } } } } } } }
  }, async (req) => {
    const ctx = ctxDe(req, req.body.simular === true), resultados = [];
    for (const it of req.body.itens) {
      let r;
      try {
        if (it.valor && (it.tipo !== 'ADCLI' || !it.movs_conc?.length)) throw Object.assign(new Error('Diferenca so como adiantamento de cliente e com os lancamentos marcados.'), { statusCode: 400 });
        const li = await orgDasLinhas([it.cba]); r = await executarLanc({ ...it, org: li.org }, ctx); }
      catch (e) { r = { status: 'X', mensagem: String(e.message || e).slice(0, 300) }; }
      req.log.info({ gfin: 'bxc_lancar', usu: ctx.usu, ref: it.ref, tipo: it.tipo, status: r.status, msg: r.mensagem }, 'lancamento pelo extrato');
      resultados.push({ ref: it.ref || '', ...r });
    }
    return { simular: ctx.simular, resultados };
  });

  // [23/11/2026] deposito em dinheiro do dia (conta de loja): as linhas DEP DIN escolhidas viram uma 712 da conta do dinheiro, ja conciliada
  app.post('/bxc/depdin', {
    ...opera, schema: { body: { type: 'object', required: ['itens'], properties: { simular: { type: 'boolean' },
      itens: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', required: ['cbas'], properties: { ref: { type: 'string', maxLength: 40 },
        cbas: { type: 'array', minItems: 1, maxItems: 150, items: { type: 'integer', minimum: 1 } } } } } } } }
  }, async (req) => {
    const ctx = ctxDe(req, req.body.simular === true), resultados = [];
    for (const it of req.body.itens) {
      let r;
      try { const li = await orgDasLinhas(it.cbas); r = await executarDepdin({ org: li.org, cbas: it.cbas }, ctx); }
      catch (e) { r = { status: 'X', mensagem: String(e.message || e).slice(0, 300) }; }
      req.log.info({ gfin: 'bxc_depdin', usu: ctx.usu, ref: it.ref, linhas: it.cbas.length, status: r.status, msg: r.mensagem }, 'deposito em dinheiro');
      resultados.push({ ref: it.ref || '', ...r });
    }
    return { simular: ctx.simular, resultados };
  });

  // -------- estorno e trilha
  app.post('/bxc/estornar', { ...opera, schema: { body: { type: 'object', required: ['log_id'], properties: { log_id: { type: 'integer', minimum: 1 } } } } }, async (req, reply) => {
    const id = num(req.body.log_id), ctx = ctxDe(req, false);
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_BXC_ESTORNO(${id}, ${ctx.usu}, '${ascii(ctx.login, 60)}'); END;`);
    const r = await megaQuery(`${SQL_LOG} WHERE L.LOG_IN_CODIGO = ${id}`);
    if (!r[0]) return reply.code(404).send({ error: 'nao_encontrado', message: 'Operacao nao encontrada.' });
    const log = linhaLog(r[0]);
    req.log.info({ gfin: 'bxc_estorno', usu: ctx.usu, log_id: id, status: log.status, msg: log.mensagem }, 'estorno');
    return { ok: log.status === 'E', log };
  });

  app.get('/bxc/feitas', auth, async (req) => {
    const d = Math.min(Math.max(parseInt(req.query.dias, 10) || 7, 1), 180), conta = num(req.query.conta);
    const logs = (await megaQuery(`${SQL_LOG} WHERE L.LOG_CH_STATUS IN ('B','E') AND L.LOG_DT_INCLUSAO >= TRUNC(SYSDATE) - ${d} ${conta ? `AND L.CTA_AGN_IN_CODIGO = ${conta}` : ''} ORDER BY L.LOG_IN_CODIGO DESC`)).map(linhaLog);
    if (logs.length) {
      const tits = await megaQuery(`SELECT T.LOG_IN_CODIGO LOG_ID, T.MOV_SEQ_IN_CODIGO SEQ, T.MOV_IN_NUMLANCTO LANC, T.AGN_IN_CODIGO AGN, T.MOV_ST_DOCUMENTO DOC, T.MOV_ST_PARCELA PARC, T.FIL_IN_CODIGO FIL, T.LGT_RE_VALOR VAL, T.LGT_RE_JUROS JUR, T.LGT_RE_MULTA MUL, T.LGT_RE_DESCONTO DES,
          T.LGT_RE_SALDO_ANT SALDO_ANT, T.LANCTO_BX BX, (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,50) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = T.AGN_IN_CODIGO) NOME
          FROM MEGA.CCS_TB_GFIN_BXC_LOG_TIT T WHERE T.LOG_IN_CODIGO IN (${logs.map(l => l.log_id).join(',')}) ORDER BY T.LGT_IN_CODIGO`);
      for (const l of logs) l.titulos = tits.filter(t => num(t.LOG_ID) === l.log_id).map(t => ({ seq: num(t.SEQ), lancto: num(t.LANC), agn_id: num(t.AGN), agn_nome: t.NOME || '', doc: t.DOC || '', parcela: t.PARC || '', fil_id: num(t.FIL), valor: num(t.VAL), juros: num(t.JUR), multa: num(t.MUL), desconto: num(t.DES), saldo_ant: num(t.SALDO_ANT), lancto_bx: t.BX ? num(t.BX) : null }));
    }
    const ok = logs.filter(l => l.status === 'B');
    return { dias: d, itens: logs, qt: ok.length, total: r2(ok.reduce((s, l) => s + l.valor_banco, 0)) };
  });

  app.post('/bxc/ignorar', { ...opera, schema: { body: { type: 'object', required: ['cba'], properties: { cba: { type: 'integer', minimum: 1 }, motivo: { type: 'string', maxLength: 200 } } } } }, async (req) => {
    const ctx = ctxDe(req);
    await megaExec(`BEGIN MERGE INTO MEGA.CCS_TB_GFIN_BXC_IGNORA I USING (SELECT ${num(req.body.cba)} C FROM DUAL) X ON (I.CBA_IN_SEQUENCIA = X.C)
      WHEN NOT MATCHED THEN INSERT (CBA_IN_SEQUENCIA, IGN_ST_MOTIVO, IGN_IN_USU, IGN_ST_USU) VALUES (X.C, '${ascii(req.body.motivo, 200)}', ${ctx.usu}, '${ascii(ctx.login, 60)}'); COMMIT; END;`);
    return { ok: true };
  });
  app.delete('/bxc/ignorar/:cba', opera, async (req) => { await megaExec(`BEGIN DELETE FROM MEGA.CCS_TB_GFIN_BXC_IGNORA WHERE CBA_IN_SEQUENCIA = ${num(req.params.cba)}; COMMIT; END;`); return { ok: true }; });
  app.get('/bxc/ignoradas', auth, async (req) => {
    const conta = num(req.query.conta);
    const rows = await megaQuery(`SELECT I.CBA_IN_SEQUENCIA CBA, I.IGN_ST_MOTIVO MOTIVO, I.IGN_ST_USU USU, TO_CHAR(I.IGN_DT,'YYYY-MM-DD HH24:MI') EM, TO_CHAR(B.CBA_DT_DATA,'YYYY-MM-DD') DT, B.CBA_RE_VALOR VL, B.CBA_CH_NATUREZA NAT, SUBSTR(B.CBA_ST_HISTORICO,1,80) HIST, B.AGN_IN_CODIGO CTA
      FROM MEGA.CCS_TB_GFIN_BXC_IGNORA I, MEGA.FIN_CONCILIACAO B WHERE B.CBA_IN_SEQUENCIA = I.CBA_IN_SEQUENCIA ${conta ? `AND B.AGN_IN_CODIGO = ${conta}` : ''} ORDER BY I.IGN_DT DESC`);
    return { itens: rows.map(r => ({ cba: num(r.CBA), motivo: r.MOTIVO || '', usuario: r.USU || '', em: r.EM || '', data: r.DT, valor: num(r.VL), natureza: r.NAT, historico: r.HIST || '', conta_id: num(r.CTA) })) };
  });

  // -------- de-para dos movimentos reais (admin)
  app.get('/bxc/depara', auth, async () => ({ itens: await deparas() }));
  app.post('/bxc/depara', { ...admin, schema: { body: { type: 'object', required: ['tpd', 'natureza', 'acao'], properties: {
    id: { type: 'integer' }, banco: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, conta: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, tpd: { type: 'string', maxLength: 10 }, hist_like: { type: 'string', maxLength: 60 }, natureza: { type: 'string', enum: ['D', 'C'] },
    acao: { type: 'integer', enum: [710, 711] }, agn_id: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, agente: { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'null' }] }, tpd_fin: { type: 'string', maxLength: 10 },
    cla_ide: { type: 'string', maxLength: 3 }, classe_ide: { type: 'string', maxLength: 3 }, classe: { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'null' }] }, ccf_ide: { type: 'string', maxLength: 3 }, ccusto_ide: { type: 'string', maxLength: 3 }, ccusto: { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'null' }] },
    pro_ide: { type: 'string', maxLength: 3 }, projeto: { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'null' }] }, historico: { type: 'string', maxLength: 120 }, auto: { anyOf: [{ type: 'boolean' }, { type: 'string' }] }, teto: { anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'null' }] }, ativo: { anyOf: [{ type: 'boolean' }, { type: 'string' }] },
    banco: { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'null' }] }, conta: { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'null' }] } } } } }, async (req) => {
    // [25/10/2026] aceita os apelidos da tela (agente, classe_ide, ccusto_ide) e booleanos em texto ('S'/'N')
    const b = req.body, ctx = ctxDe(req), id = b.id ? num(b.id) : null;
    const v = x => (x == null || x === '' ? 'NULL' : num(x));
    const v0 = x => (num(x) ? num(x) : 'NULL');   // [28/10/2026] banco/conta/agente/teto: 0 = vazio (todos); a procedure recusava 0
    const s = (x, n) => (x == null || x === '' ? 'NULL' : `'${ascii(x, n)}'`);
    const simNao = (x, padrao) => (x === true || x === 'S' || x === 'true' ? 'S' : x === false || x === 'N' || x === 'false' ? 'N' : padrao);
    const agn = b.agn_id ?? b.agente, cide = b.cla_ide || b.classe_ide || '1', kide = b.ccf_ide || b.ccusto_ide || '1';
    const sets = `BAN_IN_NUMERO = ${v0(b.banco)}, CTA_AGN_IN_CODIGO = ${v0(b.conta)}, TPD_ST_CODIGO = '${ascii(b.tpd, 10)}', DEP_ST_HIST_LIKE = ${s(b.hist_like, 60)}, DEP_CH_NATUREZA = '${b.natureza}', ACAO_IN_CODIGO = ${num(b.acao)}, AGN_IN_CODIGO = ${v0(agn)},
      TPD_FIN_ST_CODIGO = ${s(b.tpd_fin, 10)}, CLA_IDE_ST_CODIGO = ${s(cide, 3)}, CLA_IN_REDUZIDO = ${v(b.classe)}, CCF_IDE_ST_CODIGO = ${s(kide, 3)}, CCF_IN_REDUZIDO = ${v(b.ccusto)}, PRO_IDE_ST_CODIGO = ${s(b.pro_ide || '9', 3)}, PRO_IN_REDUZIDO = ${b.projeto == null || b.projeto === '' ? 2 : num(b.projeto)},
      DEP_ST_HISTORICO = ${s(b.historico, 120)}, DEP_CH_AUTO = '${simNao(b.auto, 'N')}', DEP_RE_TETO = ${v0(b.teto)}, DEP_CH_ATIVO = '${simNao(b.ativo, 'S')}', DEP_DT_ALTERACAO = SYSDATE, DEP_IN_USU = ${ctx.usu}, DEP_ST_USU = '${ascii(ctx.login, 60)}'`;
    if (id) await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_BXC_DEPARA SET ${sets} WHERE DEP_IN_CODIGO = ${id}; COMMIT; END;`);
    else await megaExec(`BEGIN INSERT INTO MEGA.CCS_TB_GFIN_BXC_DEPARA (DEP_IN_CODIGO, TPD_ST_CODIGO, DEP_CH_NATUREZA, ACAO_IN_CODIGO) VALUES (MEGA.CCS_SEQ_GFIN_BXC_DEPARA.NEXTVAL, '${ascii(b.tpd, 10)}', '${b.natureza}', ${num(b.acao)});
      UPDATE MEGA.CCS_TB_GFIN_BXC_DEPARA SET ${sets} WHERE DEP_IN_CODIGO = (SELECT MAX(DEP_IN_CODIGO) FROM MEGA.CCS_TB_GFIN_BXC_DEPARA); COMMIT; END;`);
    req.log.info({ gfin: 'bxc_depara', usu: ctx.usu, id, tpd: b.tpd }, 'de-para salvo');
    return { itens: await deparas() };
  });
  app.delete('/bxc/depara/:id', admin, async (req) => { await megaExec(`BEGIN DELETE FROM MEGA.CCS_TB_GFIN_BXC_DEPARA WHERE DEP_IN_CODIGO = ${num(req.params.id)}; COMMIT; END;`); return { itens: await deparas() }; });

  // -------- configuracao (admin): parametros BXC_* e contas do escopo
  const CHAVES = ['BXC_TOLERANCIA', 'BXC_TETO_ROBO', 'BXC_ROBO_ATIVO', 'BXC_USU_ROBO', 'BXC_JANELA_DIAS', 'BXC_TIT_DIAS_ANTES', 'BXC_TIT_DIAS_DEPOIS', 'BXC_MAX_TITULOS', 'BXC_CLA_CP_JUROS', 'BXC_CLA_CP_DESC', 'BXC_CLA_CR_JUROS', 'BXC_CLA_CR_MULTA', 'BXC_CLA_CR_DESC', 'BXC_EXIGE_COMPROV', 'BXC_COMPROV_ACIMA', 'BXC_AUTO_COB', 'BXC_USU_COB',
    'BXC_CHD_ATIVO', 'BXC_CHD_DESDE', 'BXC_CHD_USU', 'BXC_CHD_TETO', 'BXC_CHD_JANELA', 'BXC_CHD_REABRE', 'BXC_CHD_MARCA', 'BXC_CHD_WHATS', 'BXC_CHD_ZAP_LISTA', 'BXC_CHD_ACAO', 'BXC_CHD_CLASSE', 'BXC_CHD_CCUSTO'];
  app.get('/bxc/config', auth, async () => {
    const rows = await megaQuery(`SELECT PARAM_ST_CHAVE K, PARAM_RE_VALOR V, PARAM_ST_DESCRICAO D, TO_CHAR(PARAM_DT_ALTERACAO,'YYYY-MM-DD HH24:MI') EM, PARAM_ST_USU U FROM MEGA.CCS_TB_GFIN_PARAM WHERE PARAM_ST_CHAVE LIKE 'BXC_%' ORDER BY 1`);
    // [03/11/2026] uma linha so: com a coluna CTA_CH_AUTO_CHD o gateway SOAP passou a devolver "indice fora dos limites da matriz"
    // (pegadinha do gateway: quebra de linha + ORDER BY com 2 colunas; ver TMS_CCS.md)
    const contas = (await megaQuery(`SELECT K.*, (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = K.AGN_IN_CODIGO) NOME, (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,50) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = K.CTA_IN_AGN_BANCO) BANCO_NOME FROM MEGA.CCS_TB_GFIN_BXC_CONTA K ORDER BY K.FIL_IN_CODIGO, K.AGN_IN_CODIGO`))
      .map(k => ({ agn_id: num(k.AGN_IN_CODIGO), nome: k.NOME || '', fil_id: num(k.FIL_IN_CODIGO), ativa: k.CTA_CH_ATIVA === 'S', robo: k.CTA_CH_ROBO === 'S', auto_cob: k.CTA_CH_AUTO_COB === 'S', auto_chd: k.CTA_CH_AUTO_CHD === 'S', loja: k.CTA_CH_LOJA === 'S', agn_dinheiro: k.CTA_IN_AGN_DINHEIRO ? num(k.CTA_IN_AGN_DINHEIRO) : null, compl_dinheiro: k.CTA_ST_COMPL_DINHEIRO || '', teto_robo: k.CTA_RE_TETO_ROBO ? num(k.CTA_RE_TETO_ROBO) : null, agn_banco: k.CTA_IN_AGN_BANCO ? num(k.CTA_IN_AGN_BANCO) : null, banco_nome: k.BANCO_NOME || '', obs: k.CTA_ST_OBS || '' }));
    const usuRobo = rows.find(r => r.K === 'BXC_USU_ROBO');
    const robo = usuRobo && num(usuRobo.V) > 0 ? (await megaQuery(`SELECT GRU_ST_NOME N FROM MEGA.GLO_GRUPO_USUARIO WHERE GRU_IN_CODIGO = ${num(usuRobo.V)}`))[0]?.N : null;
    return { params: Object.fromEntries(rows.map(r => [r.K, num(r.V)])), detalhes: rows.map(r => ({ chave: r.K, valor: num(r.V), descricao: r.D || '', alterado_em: r.EM || '', alterado_por: r.U || '' })), contas, usuario_robo_nome: robo || '' };
  });
  app.put('/bxc/config', { ...admin, schema: { body: { type: 'object', properties: {
    params: { type: 'object', additionalProperties: { type: 'number' } },
    contas: { type: 'array', maxItems: 100, items: { type: 'object', required: ['agn_id'], properties: { agn_id: { type: 'integer' }, fil_id: { type: 'integer' }, ativa: { type: 'boolean' }, robo: { type: 'boolean' }, auto_cob: { type: 'boolean' }, auto_chd: { type: 'boolean' }, loja: { type: 'boolean' }, agn_dinheiro: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, compl_dinheiro: { type: 'string', maxLength: 120 }, teto_robo: { anyOf: [{ type: 'number' }, { type: 'null' }] }, agn_banco: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, obs: { type: 'string', maxLength: 200 } } } } } } }
  }, async (req) => {
    const ctx = ctxDe(req), ps = req.body.params || {}, cs = req.body.contas || [];
    for (const [k, v] of Object.entries(ps)) {
      if (!CHAVES.includes(k) || !Number.isFinite(Number(v))) continue;
      await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_PARAM SET PARAM_RE_VALOR = ${Number(v)}, PARAM_DT_ALTERACAO = SYSDATE, PARAM_IN_USU = ${ctx.usu}, PARAM_ST_USU = '${ascii(ctx.login, 60)}' WHERE PARAM_ST_CHAVE = '${k}'; COMMIT; END;`);
    }
    for (const c of cs) {
      const existe = (await megaQuery(`SELECT COUNT(*) N FROM MEGA.CCS_TB_GFIN_BXC_CONTA WHERE AGN_IN_CODIGO = ${num(c.agn_id)}`))[0];
      const sets = `${c.fil_id ? `FIL_IN_CODIGO = ${num(c.fil_id)},` : ''} CTA_CH_ATIVA = '${c.ativa === false ? 'N' : 'S'}', CTA_CH_ROBO = '${c.robo ? 'S' : 'N'}', ${c.auto_cob == null ? '' : `CTA_CH_AUTO_COB = '${c.auto_cob ? 'S' : 'N'}',`} ${c.auto_chd == null ? '' : `CTA_CH_AUTO_CHD = '${c.auto_chd ? 'S' : 'N'}',`} ${c.loja == null ? '' : `CTA_CH_LOJA = '${c.loja ? 'S' : 'N'}',`} ${c.agn_dinheiro === undefined ? '' : `CTA_IN_AGN_DINHEIRO = ${c.agn_dinheiro == null || c.agn_dinheiro === '' ? 'NULL' : num(c.agn_dinheiro)},`} ${c.compl_dinheiro == null ? '' : `CTA_ST_COMPL_DINHEIRO = '${ascii(c.compl_dinheiro, 120)}',`} CTA_RE_TETO_ROBO = ${c.teto_robo == null ? 'NULL' : Number(c.teto_robo)}, CTA_IN_AGN_BANCO = ${c.agn_banco == null ? 'NULL' : num(c.agn_banco)}, CTA_ST_OBS = '${ascii(c.obs, 200)}', CTA_DT_ALTERACAO = SYSDATE, CTA_IN_USU = ${ctx.usu}, CTA_ST_USU = '${ascii(ctx.login, 60)}'`;
      if (num(existe?.N)) await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_BXC_CONTA SET ${sets} WHERE AGN_IN_CODIGO = ${num(c.agn_id)}; COMMIT; END;`);
      else if (c.fil_id) await megaExec(`BEGIN INSERT INTO MEGA.CCS_TB_GFIN_BXC_CONTA (AGN_IN_CODIGO, FIL_IN_CODIGO) VALUES (${num(c.agn_id)}, ${num(c.fil_id)}); UPDATE MEGA.CCS_TB_GFIN_BXC_CONTA SET ${sets} WHERE AGN_IN_CODIGO = ${num(c.agn_id)}; COMMIT; END;`);
    }
    cacheParams = { t: 0, v: null };
    req.log.info({ gfin: 'bxc_config', usu: ctx.usu, params: Object.keys(ps), contas: cs.length }, 'configuracao salva');
    return { ok: true };
  });
  app.get('/bxc/contas-mega', admin, async (req) => {   // contas de banco do Mega para incluir no escopo
    const q = ascii(req.query.q, 40).toUpperCase();
    const rows = await megaQuery(`SELECT * FROM (SELECT C.AGN_IN_CODIGO AGN, SUBSTR(A.AGN_ST_NOME,1,60) NOME, C.BAN_IN_NUMERO BCO FROM MEGA.GLO_CONTASFIN C, MEGA.GLO_AGENTES A
      WHERE C.AGN_TAB_IN_CODIGO = 53 AND C.AGN_TAU_ST_CODIGO = 'N' AND NVL(C.BAN_IN_NUMERO, 999) <> 999 AND A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = C.AGN_PAD_IN_CODIGO AND A.AGN_IN_CODIGO = C.AGN_IN_CODIGO
      ${q ? `AND (UPPER(A.AGN_ST_NOME) LIKE '%${q}%' OR TO_CHAR(C.AGN_IN_CODIGO) = '${q}')` : ''} ORDER BY A.AGN_ST_NOME) WHERE ROWNUM <= 50`);
    return { itens: rows.map(r => ({ agn_id: num(r.AGN), nome: r.NOME || '', banco: r.BCO ? num(r.BCO) : null })) };
  });

  // -------- pedidos de liberacao de encargos
  const SQL_PED = `SELECT P.*, TO_CHAR(P.PED_DT_INCLUSAO,'YYYY-MM-DD HH24:MI') EM, TO_CHAR(P.LIB_DT,'YYYY-MM-DD HH24:MI') LIB_EM,
      (SELECT SUBSTR(MAX(A.AGN_ST_NOME),1,50) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = P.AGN_IN_CODIGO) AGN_NOME,
      (SELECT TO_CHAR(MAX(NVL(M.MOV_DT_PRORROGADO, M.MOV_DT_VENCTO)),'YYYY-MM-DD') FROM MEGA.FIN_MOVIMENTO M WHERE M.ORG_IN_CODIGO = P.ORG_IN_CODIGO AND M.MOV_TAB_IN_CODIGO = 352 AND M.MOV_SEQ_IN_CODIGO = P.MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = P.MOV_IN_NUMLANCTO) VENC
      FROM MEGA.CCS_TB_GFIN_BXC_PEDIDO P`;
  const linhaPed = r => ({ id: num(r.PED_IN_CODIGO), tipo: r.PED_CH_TIPO, org: num(r.ORG_IN_CODIGO), seq: num(r.MOV_SEQ_IN_CODIGO), lancto: num(r.MOV_IN_NUMLANCTO), agn_id: r.AGN_IN_CODIGO ? num(r.AGN_IN_CODIGO) : null, agn_nome: r.AGN_NOME || '',
    doc: r.MOV_ST_DOCUMENTO || '', parcela: r.MOV_ST_PARCELA || '', cba: r.CBA_IN_SEQUENCIA ? num(r.CBA_IN_SEQUENCIA) : null, saldo: num(r.PED_RE_SALDO), valor_banco: num(r.PED_RE_VALOR_BANCO),
    calc: { juros: num(r.PED_RE_JUROS_CALC), multa: num(r.PED_RE_MULTA_CALC), desconto: num(r.PED_RE_DESC_CALC) }, pedido: { juros: num(r.PED_RE_JUROS_PED), multa: num(r.PED_RE_MULTA_PED), desconto: num(r.PED_RE_DESC_PED) },
    motivo: r.PED_ST_MOTIVO || '', status: r.PED_CH_STATUS, solicitante: r.SOL_USU_ST_LOGIN || '', em: r.EM || '', liberador: r.LIB_USU_ST_LOGIN || '', liberado_em: r.LIB_EM || '', lib_em: r.LIB_EM || '', parecer: r.LIB_ST_PARECER || '', log_id: r.LOG_IN_CODIGO ? num(r.LOG_IN_CODIGO) : null,
    titulo: { doc: r.MOV_ST_DOCUMENTO || '', parcela: r.MOV_ST_PARCELA || '', agn_id: r.AGN_IN_CODIGO ? num(r.AGN_IN_CODIGO) : null, agn_nome: r.AGN_NOME || '', saldo: num(r.PED_RE_SALDO), venc: r.VENC || '' } });
  app.get('/bxc/pedidos', auth, async (req) => {
    const stRaw = String(req.query.status || 'P').toUpperCase();
    const st = (stRaw === 'H' ? 'LNUC' : stRaw.replace(/[^PLNUC]/g, '')) || 'P', dias_ = Math.min(parseInt(req.query.dias, 10) || 90, 365);   // H = historico (liberados, negados, usados, cancelados)
    const rows = await megaQuery(`${SQL_PED} WHERE P.PED_CH_STATUS IN (${[...st].map(c => `'${c}'`).join(',')}) AND P.PED_DT_INCLUSAO >= TRUNC(SYSDATE) - ${dias_} ORDER BY P.PED_IN_CODIGO DESC`);
    return { itens: rows.map(linhaPed) };
  });
  app.post('/bxc/pedidos', { ...opera, schema: { body: { type: 'object', required: ['tipo', 'org', 'seq', 'lancto', 'pedido'], properties: {
    tipo: { type: 'string', enum: ['P', 'R'] }, org: { type: 'integer' }, seq: { type: 'integer' }, lancto: { type: 'integer' }, cba: { type: 'integer' }, saldo: { type: 'number' }, valor_banco: { type: 'number' },
    calc: { type: 'object' }, pedido: { type: 'object', required: ['juros', 'multa', 'desconto'] }, motivo: { type: 'string', minLength: 5, maxLength: 400 } } } } }, async (req) => {
    const b = req.body, ctx = ctxDe(req), c = b.calc || {}, p = b.pedido;
    const t = (await megaQuery(`SELECT AGN_IN_CODIGO AGN, MOV_ST_DOCUMENTO DOC, MOV_ST_PARCELA PARC, NVL(MOV_RE_SALDOCPACRE,0) SALDO FROM MEGA.FIN_MOVIMENTO WHERE ORG_IN_CODIGO = ${num(b.org)} AND MOV_TAB_IN_CODIGO = 352 AND MOV_SEQ_IN_CODIGO = ${num(b.seq)} AND MOV_IN_NUMLANCTO = ${num(b.lancto)}`))[0];
    if (!t) { const e = new Error('Titulo nao encontrado'); e.statusCode = 404; throw e; }
    await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_BXC_PEDIDO SET PED_CH_STATUS = 'C' WHERE PED_CH_STATUS = 'P' AND ORG_IN_CODIGO = ${num(b.org)} AND MOV_SEQ_IN_CODIGO = ${num(b.seq)} AND MOV_IN_NUMLANCTO = ${num(b.lancto)};
      INSERT INTO MEGA.CCS_TB_GFIN_BXC_PEDIDO (PED_IN_CODIGO, PED_CH_TIPO, ORG_IN_CODIGO, MOV_SEQ_IN_CODIGO, MOV_IN_NUMLANCTO, AGN_IN_CODIGO, MOV_ST_DOCUMENTO, MOV_ST_PARCELA, CBA_IN_SEQUENCIA, PED_RE_SALDO, PED_RE_VALOR_BANCO,
        PED_RE_JUROS_CALC, PED_RE_MULTA_CALC, PED_RE_DESC_CALC, PED_RE_JUROS_PED, PED_RE_MULTA_PED, PED_RE_DESC_PED, PED_ST_MOTIVO, PED_CH_STATUS, SOL_USU_IN_CODIGO, SOL_USU_ST_LOGIN)
      VALUES (MEGA.CCS_SEQ_GFIN_BXC_PEDIDO.NEXTVAL, '${b.tipo}', ${num(b.org)}, ${num(b.seq)}, ${num(b.lancto)}, ${num(t.AGN)}, '${ascii(t.DOC, 30)}', '${ascii(t.PARC, 10)}', ${b.cba ? num(b.cba) : 'NULL'}, ${f2(b.saldo ?? t.SALDO)}, ${f2(b.valor_banco)},
        ${f2(c.juros)}, ${f2(c.multa)}, ${f2(c.desconto)}, ${f2(p.juros)}, ${f2(p.multa)}, ${f2(p.desconto)}, '${ascii(b.motivo, 400)}', 'P', ${ctx.usu}, '${ascii(ctx.login, 60)}'); COMMIT; END;`);
    const r = await megaQuery(`${SQL_PED} WHERE P.ORG_IN_CODIGO = ${num(b.org)} AND P.MOV_SEQ_IN_CODIGO = ${num(b.seq)} AND P.MOV_IN_NUMLANCTO = ${num(b.lancto)} AND P.PED_CH_STATUS = 'P' ORDER BY P.PED_IN_CODIGO DESC`);
    req.log.info({ gfin: 'bxc_pedido', usu: ctx.usu, lancto: b.lancto }, 'pedido de liberacao de encargos');
    return { pedido: r[0] ? linhaPed(r[0]) : null };
  });
  const decide = (status) => async (req, reply) => {
    const id = num(req.params.id), ctx = ctxDe(req), b = req.body || {};
    const atual = (await megaQuery(`SELECT PED_CH_STATUS ST FROM MEGA.CCS_TB_GFIN_BXC_PEDIDO WHERE PED_IN_CODIGO = ${id}`))[0];
    if (!atual) return reply.code(404).send({ error: 'nao_encontrado', message: 'Pedido nao encontrado.' });
    if (atual.ST !== 'P') return reply.code(409).send({ error: 'ja_decidido', message: `Pedido ja ${atual.ST === 'L' ? 'liberado' : atual.ST === 'N' ? 'negado' : atual.ST === 'U' ? 'usado' : 'cancelado'}.` });
    const ajuste = status === 'L' && b.pedido ? `, PED_RE_JUROS_PED = ${f2(b.pedido.juros)}, PED_RE_MULTA_PED = ${f2(b.pedido.multa)}, PED_RE_DESC_PED = ${f2(b.pedido.desconto)}` : '';
    await megaExec(`BEGIN UPDATE MEGA.CCS_TB_GFIN_BXC_PEDIDO SET PED_CH_STATUS = '${status}', LIB_USU_IN_CODIGO = ${ctx.usu}, LIB_USU_ST_LOGIN = '${ascii(ctx.login, 60)}', LIB_DT = SYSDATE, LIB_ST_PARECER = '${ascii(b.parecer, 400)}' ${ajuste} WHERE PED_IN_CODIGO = ${id}; COMMIT; END;`);
    const r = await megaQuery(`${SQL_PED} WHERE P.PED_IN_CODIGO = ${id}`);
    req.log.info({ gfin: 'bxc_pedido_decisao', usu: ctx.usu, id, status }, 'decisao do pedido de encargos');
    return { pedido: linhaPed(r[0]) };
  };
  app.post('/bxc/pedidos/:id/liberar', libera, decide('L'));
  app.post('/bxc/pedidos/:id/negar', libera, decide('N'));

  // -------- comprovante (PIX/TED) com OCR
  app.post('/bxc/comprovante', opera, async (req, reply) => {
    const ctx = ctxDe(req);
    let arquivo = null, campos = {};
    for await (const part of req.parts()) {
      if (part.type === 'file') arquivo = { nome: part.filename, mime: part.mimetype, buf: await part.toBuffer() };
      else campos[part.fieldname] = part.value;
    }
    if (!arquivo || !arquivo.buf?.length) return reply.code(400).send({ error: 'sem_arquivo', message: 'Envie o comprovante (imagem ou PDF).' });
    const pasta = path.join(UPLOADS, new Date().toISOString().slice(0, 7));
    fs.mkdirSync(pasta, { recursive: true });
    const ext = (path.extname(arquivo.nome || '') || { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' }[arquivo.mime] || '.bin').toLowerCase().slice(0, 6);
    const destino = path.join(pasta, `${crypto.randomUUID()}${ext}`);
    fs.writeFileSync(destino, arquivo.buf);
    const hash = crypto.createHash('sha256').update(arquivo.buf).digest('hex');
    const { ocr, modelo, motivo } = await lerComprovante(arquivo.buf, arquivo.mime);
    const conf = confereComprovante(ocr, campos.valor_esperado);
    const dataOcr = ocr?.data && ehData(ocr.data) ? dt(ocr.data) : 'NULL';
    const token = crypto.randomUUID();
    await megaExec(`BEGIN INSERT INTO MEGA.CCS_TB_GFIN_BXC_COMPROV (COMP_IN_CODIGO, COMP_ST_ARQUIVO, COMP_ST_NOME, COMP_ST_MIME, COMP_IN_BYTES, COMP_ST_HASH, COMP_RE_VALOR, COMP_DT_DATA, COMP_ST_FAVORECIDO, COMP_ST_PAGADOR, COMP_ST_IDTRANSACAO, COMP_ST_BANCO,
      COMP_CH_CONFERE, COMP_ST_OCR, COMP_ST_MOTIVO, CBA_IN_SEQUENCIA, USU_IN_CODIGO, USU_ST_LOGIN)
      VALUES (MEGA.CCS_SEQ_GFIN_BXC_COMPROV.NEXTVAL, '${ascii(path.relative(UPLOADS, destino), 300)}', '${ascii(arquivo.nome, 200)}', '${ascii(arquivo.mime, 80)}', ${arquivo.buf.length}, '${hash}', ${ocr?.valor != null ? f2(ocr.valor) : 'NULL'}, ${dataOcr},
      '${ascii(ocr?.favorecido, 120)}', '${ascii(ocr?.pagador, 120)}', '${ascii(ocr?.id_transacao, 80)}', '${ascii(ocr?.banco, 60)}', '${conf.confere}', '${ascii(ocr ? JSON.stringify({ ...ocr, modelo, token }) : `{"token":"${token}"}`, 3900)}', '${ascii(motivo || conf.motivo, 400)}',
      ${campos.cba ? num(campos.cba) : 'NULL'}, ${ctx.usu}, '${ascii(ctx.login, 60)}'); COMMIT; END;`);
    const id = (await megaQuery(`SELECT MAX(COMP_IN_CODIGO) ID FROM MEGA.CCS_TB_GFIN_BXC_COMPROV WHERE COMP_ST_HASH = '${hash}' AND USU_IN_CODIGO = ${ctx.usu}`))[0];
    req.log.info({ gfin: 'bxc_comprovante', usu: ctx.usu, bytes: arquivo.buf.length, confere: conf.confere, ocr: !!ocr }, 'comprovante lido');
    return { comp_id: id ? num(id.ID) : null, ocr, modelo, confere: conf.confere, motivo: motivo || conf.motivo, hash };
  });
  app.get('/bxc/comprovante/:id', auth, async (req, reply) => {
    const r = (await megaQuery(`SELECT COMP_ST_ARQUIVO ARQ, COMP_ST_MIME MIME, COMP_ST_NOME NOME FROM MEGA.CCS_TB_GFIN_BXC_COMPROV WHERE COMP_IN_CODIGO = ${num(req.params.id)}`))[0];
    if (!r) return reply.code(404).send({ error: 'nao_encontrado' });
    const caminho = path.join(UPLOADS, r.ARQ);
    if (!caminho.startsWith(UPLOADS) || !fs.existsSync(caminho)) return reply.code(404).send({ error: 'arquivo_ausente' });
    reply.header('Content-Disposition', `inline; filename="${ascii(r.NOME || 'comprovante', 80)}"`);
    return reply.type(r.MIME || 'application/octet-stream').send(fs.createReadStream(caminho));
  });

  // -------- robo
  app.post('/bxc/robo/rodar', admin, async (req) => {
    const quem = `manual por ${req.user.login || req.user.sub}`;
    return { ...(await rodarRobo(app, quem)), cobranca: await rodarCobranca(app, quem), chdev: await rodarChdev(app, quem) };
  });
  if (process.env.BXC_ROBO !== '0') {
    let rodando = false, rodandoCob = false;
    const timer = setInterval(async () => {
      if (rodando) return; rodando = true;
      try { await rodarRobo(app, 'agendado'); } catch (e) { app.log.error({ bxc: 'robo', err: String(e.message || e) }, 'robo falhou'); }
      try { await rodarChdev(app, 'agendado'); } catch (e) { app.log.error({ bxc: 'chdev', err: String(e.message || e) }, 'robo do cheque devolvido falhou'); } finally { rodando = false; }
    }, 10 * 60 * 1000);
    timer.unref?.();
    const timerCob = setInterval(async () => {
      if (rodandoCob) return; rodandoCob = true;
      try { await rodarCobranca(app, 'agendado'); } catch (e) { app.log.error({ bxc: 'cobranca', err: String(e.message || e) }, 'robo da cobranca falhou'); } finally { rodandoCob = false; }
    }, 5 * 60 * 1000);
    timerCob.unref?.();
  }
}
