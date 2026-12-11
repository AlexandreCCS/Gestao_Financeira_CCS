// [02/12/2026 - CRIADO POR ALEXANDRE CARVALHO] CHEQUES NO GESTOR (Quality) - F1 cadastro e consulta + F6 posicao.
// Leva a customizacao "Cadastro de Cheque" do Mega (MEGA.CUS_FIN_CHEQUESCRE + _OCO/_LOG) para o Gestor com as MESMAS tabelas e rotinas:
//   leitura pela view MEGA.CCS_VW_GFIN_CHQ (cheque + agente + banco + dados novos do Gestor + ultima ocorrencia + SITUACAO unica);
//   escrita pelas procedures CCS_P_GFIN_CHQ_INCLUI / _ALTERA / _EXCLUI (sql/52: token + log + savepoint + simular), que gravam na
//   tabela do Mega e deixam o trigger CCS_T_CTRL_CHEQ fazer saldos, conta 1100, data do dia e CUS_IN_SEQUENCIA.
// Permissao: modulo CHEQUES (sql/52), conferido em toda rota. Resultado das procedures e lido pelo token em CCS_TB_GFIN_CHQ_LOG.
// SITUACAO (view): A_COMPENSAR (na carteira, pre-datado) | DISPONIVEL (na carteira, ja pode depositar) | REPASSADO | REPASSE_PARCIAL |
//   DEPOSITADO (lote do Gestor, F4) | DEVOLVIDO | REAPRESENTADO (F5). SIT_CR: SEM_BAIXA | PARCIAL | BAIXADO (contas a receber).
import crypto from 'node:crypto';
import { megaQuery, megaExec } from '../soap/mega.js';

const MOD = 'CHEQUES';
const temModulo = (u, cod) => u?.perm === 'A' || (u?.modulos || []).some(m => m.codigo === cod);
const num = v => Number(v || 0);
const n = v => (v == null || v === '' || Number.isNaN(Number(v))) ? 'NULL' : Number(v);
// [11/12/2026] busca sem acento dos dois lados (o nome no Mega tem acento; ascii() so tirava do texto digitado)
const SEM_ACENTO = c => `TRANSLATE(UPPER(${c}), UNISTR('\\00C1\\00C0\\00C2\\00C3\\00C4\\00C9\\00C8\\00CA\\00CB\\00CD\\00CC\\00CE\\00CF\\00D3\\00D2\\00D4\\00D5\\00D6\\00DA\\00D9\\00DB\\00DC\\00C7'), 'AAAAAEEEEIIIIOOOOOUUUUC')`;
const ascii = (s, max) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, ' ').replace(/'/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const str = (s, max) => { const v = ascii(s, max); return v ? `'${v}'` : 'NULL'; };
const isoDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const dt = s => isoDate(s) ? `TO_DATE('${s}','YYYY-MM-DD')` : 'NULL';
const token = () => 'CHQ' + crypto.randomBytes(14).toString('hex');
const SITUACOES = ['A_COMPENSAR', 'DISPONIVEL', 'REPASSADO', 'REPASSE_PARCIAL', 'DEPOSITADO', 'DEVOLVIDO', 'REAPRESENTADO'];
const SIT_CR = ['SEM_BAIXA', 'PARCIAL', 'BAIXADO'];

const COLS = `V.SEQ, V.ORG, V.FIL, V.AGN, V.AGN_NOME, V.AGN_FANTASIA, V.AGN_CGC, V.BANCO, V.BANCO_NOME, V.AGENCIA, V.CONTA, V.NUMERO,
       TO_CHAR(V.DT_CADASTRO,'YYYY-MM-DD') DT_CADASTRO, TO_CHAR(V.DT_PRE,'YYYY-MM-DD') DT_PRE, TO_CHAR(V.DT_EMISSAO,'YYYY-MM-DD') DT_EMISSAO,
       V.VALOR, V.SALDO_REC, V.SALDO_PAG, V.TERCEIRO, V.EMITENTE, V.CPFCNPJ, V.STATUS, V.STATUS_TXT, V.TIPO, V.CODBARRAS, V.CMC7, V.TROCA_SEQ, V.REP, V.CPA_AGN,
       V.INC_USU, TO_CHAR(V.DT_INC,'YYYY-MM-DD HH24:MI') DT_INC, V.ALT_USU, TO_CHAR(V.DT_ALT,'YYYY-MM-DD HH24:MI') DT_ALT,
       V.APRESENT, V.DEVOL, V.LOTE, V.OBS, V.QT_OCO, SUBSTR(V.ULT_OCO,1,160) ULT_OCO, TO_CHAR(V.ULT_OCO_DT,'YYYY-MM-DD HH24:MI') ULT_OCO_DT, V.SIT_CR, V.SITUACAO,
       CASE WHEN V.STATUS = 'D' OR V.DEVOL IS NOT NULL THEN (SELECT MAX(D.DEV_ST_ALINEA) KEEP (DENSE_RANK LAST ORDER BY D.DEV_IN_CODIGO) FROM MEGA.CCS_TB_GFIN_CHQ_DEV D WHERE D.CUS_IN_SEQUENCIA = V.SEQ) END DEV_ALINEA,
       CASE WHEN V.STATUS = 'D' OR V.DEVOL IS NOT NULL THEN (SELECT TO_CHAR(MAX(D.DEV_DT_DATA),'YYYY-MM-DD') FROM MEGA.CCS_TB_GFIN_CHQ_DEV D WHERE D.CUS_IN_SEQUENCIA = V.SEQ) END DEV_DT,
       REGEXP_SUBSTR(V.STATUS_TXT, 'MOTIVO ([0-9?]+)', 1, 1, NULL, 1) MOT_TXT`;   // [07/12/2026] motivo da devolucao: alinea da ultima devolucao do Gestor (F5) ou "MOTIVO xx" do status do Mega

const mapa = r => ({
  seq: num(r.SEQ), org: num(r.ORG), fil: num(r.FIL), agn: num(r.AGN), agn_nome: r.AGN_NOME || '', agn_fantasia: r.AGN_FANTASIA || '', agn_cgc: r.AGN_CGC || '',
  banco: r.BANCO || '', banco_nome: r.BANCO_NOME || '', agencia: r.AGENCIA || '', conta: r.CONTA || '', numero: r.NUMERO || '',
  dt_cadastro: r.DT_CADASTRO || null, dt_pre: r.DT_PRE || null, dt_emissao: r.DT_EMISSAO || null,
  valor: num(r.VALOR), saldo_rec: num(r.SALDO_REC), saldo_pag: num(r.SALDO_PAG), terceiro: r.TERCEIRO || '', emitente: r.EMITENTE || '', cpfcnpj: r.CPFCNPJ || '',
  status: r.STATUS || '', status_txt: r.STATUS_TXT || '', tipo: r.TIPO || 'C', codbarras: r.CODBARRAS || '', cmc7: r.CMC7 || '', troca_seq: r.TROCA_SEQ ? num(r.TROCA_SEQ) : null,
  rep: r.REP ? num(r.REP) : null, cpa_agn: r.CPA_AGN ? num(r.CPA_AGN) : null, inc_usu: r.INC_USU ? num(r.INC_USU) : null, dt_inc: r.DT_INC || null, alt_usu: r.ALT_USU ? num(r.ALT_USU) : null, dt_alt: r.DT_ALT || null,
  apresent: num(r.APRESENT) || 1, devol: r.DEVOL || null, lote: r.LOTE ? num(r.LOTE) : null, obs: r.OBS || '',
  dev_alinea: r.DEV_ALINEA || r.MOT_TXT || '', dev_dt: r.DEV_DT || null,
  qt_oco: num(r.QT_OCO), ult_oco: r.ULT_OCO || '', ult_oco_dt: r.ULT_OCO_DT || null, sit_cr: r.SIT_CR, situacao: r.SITUACAO,
  total: r.TOTAL != null ? num(r.TOTAL) : undefined,
});

async function resultado(tok) {
  const rows = await megaQuery(`SELECT LOG_IN_CODIGO ID, LOG_CH_STATUS ST, CUS_IN_SEQUENCIA SEQ, LOG_ST_MENSAGEM MSG FROM MEGA.CCS_TB_GFIN_CHQ_LOG WHERE LOG_ST_TOKEN = '${tok}'`);
  const r = rows[0] || {};
  return { log_id: num(r.ID), status: r.ST || 'X', seq: r.SEQ ? num(r.SEQ) : null, mensagem: r.MSG || 'Sem resposta do banco.' };
}

export default async function chequesRoutes(app) {
  const guard = { preHandler: [app.authenticate] };
  const nega = (reply) => reply.code(403).send({ error: 'sem_modulo', message: 'Seu usuario nao tem o modulo Cheques.' });
  const ctxDe = req => ({ usu: Number(req.user.sub), login: ascii(req.user.login || req.user.nome || '', 60) });

  // -------- filiais com cheque (para o filtro e para o formulario)
  app.get('/cheques/filtros', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const rows = await megaQuery(`
      SELECT V.ORG, V.FIL,
             (SELECT SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME), 1, 40) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = V.FIL) NOME,
             COUNT(*) N,
             SUM(CASE WHEN V.SITUACAO IN ('A_COMPENSAR', 'DISPONIVEL', 'REPASSE_PARCIAL') THEN 1 ELSE 0 END) CARTEIRA,
             MAX(V.DT_INC) ULT
        FROM MEGA.CCS_VW_GFIN_CHQ V
       GROUP BY V.ORG, V.FIL
       ORDER BY N DESC`);
    return {
      filiais: rows.map(r => ({ org: num(r.ORG), fil: num(r.FIL), nome: r.NOME || `Filial ${r.FIL}`, n: num(r.N), carteira: num(r.CARTEIRA) })),
      situacoes: SITUACOES, sit_cr: SIT_CR,
    };
  });

  // -------- busca de agente (cliente) para o cadastro
  app.get('/cheques/agentes', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const q = ascii(req.query?.q || '', 60).toUpperCase();
    if (q.length < 2) return { itens: [] };
    const tau = req.query?.tau === 'F' ? 'F' : 'C';   // C = cliente (padrao) | F = fornecedor (pagamento com cheque, F3)
    const cod = /^\d+$/.test(q) ? Number(q) : null;
    const dig = q.replace(/\D/g, '');
    const rows = await megaQuery(`
      SELECT A.AGN_IN_CODIGO ID, SUBSTR(A.AGN_ST_NOME, 1, 60) NOME, SUBSTR(A.AGN_ST_FANTASIA, 1, 40) FANT, A.AGN_ST_CGC CGC
        FROM MEGA.GLO_AGENTES A
       WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1
         AND EXISTS (SELECT 1 FROM MEGA.GLO_AGENTES_ID I WHERE I.AGN_TAB_IN_CODIGO = 53 AND I.AGN_IN_CODIGO = A.AGN_IN_CODIGO AND I.AGN_TAU_ST_CODIGO = '${tau}')
         AND (${SEM_ACENTO('A.AGN_ST_NOME')} LIKE '%${q}%' OR ${SEM_ACENTO('A.AGN_ST_FANTASIA')} LIKE '%${q}%'
              ${cod ? `OR A.AGN_IN_CODIGO = ${cod}` : ''} ${dig.length >= 5 ? `OR REPLACE(REPLACE(REPLACE(A.AGN_ST_CGC, '.', ''), '/', ''), '-', '') LIKE '%${dig}%'` : ''})
       ORDER BY CASE WHEN ${SEM_ACENTO('A.AGN_ST_NOME')} LIKE '${q}%' THEN 0 ELSE 1 END, A.AGN_ST_NOME
       FETCH FIRST 25 ROWS ONLY`);
    return { itens: rows.map(r => ({ id: num(r.ID), nome: r.NOME || '', fantasia: r.FANT || '', cgc: r.CGC || '' })) };
  });

  // -------- grade
  app.get('/cheques', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const p = req.query || {};
    const w = [];
    if (p.fil) w.push(`V.FIL IN (${String(p.fil).split(',').map(Number).filter(Boolean).join(',') || 0})`);
    if (p.situacao) { const s = String(p.situacao).split(',').filter(x => SITUACOES.includes(x)); if (s.length) w.push(`V.SITUACAO IN (${s.map(x => `'${x}'`).join(',')})`); }
    if (p.sit_cr) { const s = String(p.sit_cr).split(',').filter(x => SIT_CR.includes(x)); if (s.length) w.push(`V.SIT_CR IN (${s.map(x => `'${x}'`).join(',')})`); }
    if (p.agn) w.push(`V.AGN = ${num(p.agn)}`);
    if (isoDate(p.pre_de)) w.push(`V.DT_PRE >= ${dt(p.pre_de)}`);
    if (isoDate(p.pre_ate)) w.push(`V.DT_PRE <= ${dt(p.pre_ate)}`);
    if (p.com_saldo === '1' || p.com_saldo === 'P') w.push(`V.SALDO_PAG > 0`);
    if (p.com_saldo === 'R') w.push(`V.SALDO_REC > 0`);
    if (p.status) w.push(`V.STATUS = '${p.status === 'D' ? 'D' : 'B'}'`);
    if (p.seq) w.push(`V.SEQ = ${num(p.seq)}`);
    const q = ascii(p.q || '', 60).toUpperCase().replace(/^R\$\s*/, '');   // [11/12/2026] "R$ 1.234,56" tambem
    let rankSql = '';
    if (q) {
      const dig = q.replace(/\D/g, '');
      // [03/12/2026] Quality: busca por VALOR e por CODIGO DO AGENTE (cheque de teste 10,00 do agente 1000 nao aparecia).
      // "10,00" / "1.234,56" / "10.50" = so valor (antes virava "1000" e achava conta/numero com 1000); numero puro = numero, conta, seq,
      // codigo do agente ou valor inteiro.
      const dinheiro = /^\d{1,3}(\.\d{3})*,\d{1,2}$|^\d+,\d{1,2}$|^\d+\.\d{1,2}$/.test(q);
      const val = dinheiro ? Number(/,/.test(q) ? q.replace(/\./g, '').replace(',', '.') : q) : null;
      const soDig = /^\d+$/.test(q);
      // [07/12/2026] Quality: "000006" trazia 1.904 cheques (numero LIKE '%6%': todo cheque com um 6 no numero) e os dois cheques 000006 ficavam
      // no meio e no fim da lista. Agora: so digitos e ha cheque com ESSE numero (sem os zeros a esquerda) com os outros filtros -> so esses.
      // Sem cheque com o numero exato, segue a busca ampla abaixo (parte do numero, conta, seq, agente, valor, CNPJ).
      // [07/12/2026] Quality: "1000" e numero de cheque (001000) E codigo de agente; so o numero exato escondia os cheques do agente 1000.
      // A busca exata agora e numero exato OU codigo do agente exato.
      // [11/12/2026] Quality: com filial escolhida o numero exato nao existia e caia na busca ampla; sem filial vinha SO o exato.
      // Agora sempre a busca ampla (exato + parte do numero + seq/agente/valor) e o numero EXATO vem primeiro, depois quem CONTEM o numero,
      // depois seq/agente iguais, e por ultimo o resto (ex.: seq 2224 acha o cheque 900326 - e o SEQ dele, nao o numero).
      const num0 = soDig ? dig.replace(/^0+/, '') : '';
      if (num0) rankSql = `CASE WHEN LTRIM(V.NUMERO, '0') = '${num0}' THEN 0 WHEN LTRIM(V.NUMERO, '0') LIKE '%${num0}%' THEN 1
                              WHEN V.SEQ = ${Number(dig) || 0}${dig.length <= 9 ? ` OR V.AGN = ${Number(dig)}` : ''} THEN 2 ELSE 3 END`;
      w.push(`(${SEM_ACENTO('V.EMITENTE')} LIKE '%${q}%' OR ${SEM_ACENTO('V.AGN_NOME')} LIKE '%${q}%' OR ${SEM_ACENTO('V.AGN_FANTASIA')} LIKE '%${q}%'
               ${dinheiro && Number.isFinite(val) ? `OR V.VALOR = ${val}` : ''}
               ${dig && !dinheiro ? `OR LTRIM(V.NUMERO, '0') LIKE '%${dig.replace(/^0+/, '')}%' OR V.CONTA LIKE '%${dig}%' OR V.SEQ = ${Number(dig) || 0}` : ''}
               ${soDig && dig.length <= 9 ? `OR V.AGN = ${Number(dig)} OR V.VALOR = ${Number(dig)}` : ''}
               ${!dinheiro && dig.length >= 5 ? `OR REGEXP_REPLACE(V.AGN_CGC, '[^0-9]', '') LIKE '%${dig}%' OR REGEXP_REPLACE(V.CPFCNPJ, '[^0-9]', '') LIKE '%${dig}%'` : ''})`);
    }
    // [10/12/2026] Quality: exportar = todos os cheques dos filtros (a grade mostra 500 de ~8.500)
    const limite = Math.min(Math.max(num(p.limite) || 300, 50), p.exportar === '1' ? 20000 : 2000);
    // [11/12/2026] Quality: ordenar pela coluna clicada na grade (lista branca; texto sem acento e sem caixa; vazios no fim)
    const AI = c => `NLSSORT(${c}, 'NLS_SORT=GENERIC_M_AI')`;
    const ORD = { seq: 'V.SEQ', fil: 'V.FIL', pre: 'V.DT_PRE', num: "LPAD(LTRIM(V.NUMERO, '0'), 20, '0')", bco: 'V.BANCO {d}, V.AGENCIA {d}, V.CONTA',
      emi: AI('V.EMITENTE'), cli: AI('V.AGN_NOME'), val: 'V.VALOR', rec: 'V.SALDO_REC', pag: 'V.SALDO_PAG', sit: 'V.SITUACAO', cr: 'V.SIT_CR', mot: 'DEV_ALINEA' };
    const dirSql = p.dir === 'desc' ? 'DESC' : 'ASC';
    const ordSql = Object.hasOwn(ORD, p.ordem || "") ? `${ORD[p.ordem].replace(/\{d\}/g, dirSql)} ${dirSql} NULLS LAST` : '';
    const rows = await megaQuery(`
      SELECT ${COLS}, COUNT(*) OVER () TOTAL
        FROM MEGA.CCS_VW_GFIN_CHQ V
       ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
       ORDER BY ${ordSql ? ordSql + ', ' : rankSql ? rankSql + ', ' : ''}V.DT_PRE DESC, V.SEQ DESC
       FETCH FIRST ${limite} ROWS ONLY`);
    const itens = rows.map(mapa);
    return { itens, total: itens[0]?.total ?? 0, limite };
  });

  // -------- posicao (painel F6)
  app.get('/cheques/painel', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const fil = String(req.query?.fil || '').split(',').map(Number).filter(Boolean);
    const wf = fil.length ? `WHERE V.FIL IN (${fil.join(',')})` : '';
    const [cards, venc, filiais, devol] = await Promise.all([
      megaQuery(`SELECT V.SITUACAO, V.SIT_CR, COUNT(*) N, SUM(V.VALOR) V, SUM(V.SALDO_PAG) SP, SUM(V.SALDO_REC) SR FROM MEGA.CCS_VW_GFIN_CHQ V ${wf} GROUP BY V.SITUACAO, V.SIT_CR`),
      megaQuery(`SELECT TO_CHAR(TRUNC(V.DT_PRE),'YYYY-MM-DD') D, COUNT(*) N, SUM(V.SALDO_PAG) SP FROM MEGA.CCS_VW_GFIN_CHQ V ${wf ? wf + ' AND' : 'WHERE'} V.SITUACAO IN ('A_COMPENSAR','DISPONIVEL','REPASSE_PARCIAL') AND V.DT_PRE BETWEEN TRUNC(SYSDATE) - 30 AND TRUNC(SYSDATE) + 30 GROUP BY TRUNC(V.DT_PRE) ORDER BY 1`),
      megaQuery(`SELECT V.FIL, (SELECT SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME), 1, 30) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = V.FIL) NOME, V.SITUACAO, COUNT(*) N, SUM(V.SALDO_PAG) SP, SUM(V.VALOR) V FROM MEGA.CCS_VW_GFIN_CHQ V ${wf} GROUP BY V.FIL, V.SITUACAO ORDER BY 1, 3`),
      megaQuery(`SELECT NVL(V.DEVOL, 'N') DEVOL, COUNT(*) N, SUM(V.VALOR) V, SUM(V.SALDO_PAG) SP FROM MEGA.CCS_VW_GFIN_CHQ V ${wf ? wf + ' AND' : 'WHERE'} V.STATUS = 'D' GROUP BY NVL(V.DEVOL, 'N')`),
    ]);
    return {
      cards: cards.map(r => ({ situacao: r.SITUACAO, sit_cr: r.SIT_CR, n: num(r.N), valor: num(r.V), saldo_pag: num(r.SP), saldo_rec: num(r.SR) })),
      vencimentos: venc.map(r => ({ dia: r.D, n: num(r.N), saldo_pag: num(r.SP) })),
      filiais: filiais.map(r => ({ fil: num(r.FIL), nome: r.NOME || `Filial ${r.FIL}`, situacao: r.SITUACAO, n: num(r.N), saldo_pag: num(r.SP), valor: num(r.V) })),
      devolvidos: devol.map(r => ({ devol: r.DEVOL, n: num(r.N), valor: num(r.V), saldo_pag: num(r.SP) })),
      hoje: new Date().toISOString().slice(0, 10),
    };
  });

  // -------- titulos em aberto para baixar (R) ou pagar (P) com cheque (F2/F3). Todas as organizacoes do agente: a rotina do Mega
  // (CCS_P_BAIXA_CHEQUE.F_ORG_TITULO) escolhe o titulo pela chave tab/seq/lancto, e o cliente da industria tem titulos na org 10.
  app.get('/cheques/titulos', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const p = req.query || {}; const tipo = p.tipo === 'P' ? 'P' : 'R'; const agn = num(p.agn); const doc = ascii(p.doc || '', 30).toUpperCase();
    if (!agn && doc.length < 2) return reply.code(400).send({ error: 'busca', message: 'Informe o agente ou o numero do documento.' });
    const w = [`NVL(A.SALDO_EM_ABERTO, 0) > 0`];
    if (agn) w.push(`A.AGN_IN_CODIGO = ${agn}`);
    if (doc) w.push(`UPPER(A.MOV_ST_DOCUMENTO) LIKE '${doc}%'`);
    if (num(p.org)) w.push(`A.ORG_IN_CODIGO = ${num(p.org)}`);
    const rows = tipo === 'R'
      ? await megaQuery(`
        SELECT A.ORG_IN_CODIGO ORG, A.FIL_IN_CODIGO FIL, A.MOV_TAB_IN_CODIGO TAB, A.MOV_SEQ_IN_CODIGO MSEQ, A.MOV_IN_NUMLANCTO LANC, A.MOV_ST_DOCUMENTO DOC, A.MOV_ST_PARCELA PARC,
               A.TPD_ST_CODIGO TPD, A.AGN_IN_CODIGO AGN, NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA) NOME, TO_CHAR(A.MOV_DT_DATADOCTO,'YYYY-MM-DD') EMISSAO, TO_CHAR(A.MOV_DT_VENCTO,'YYYY-MM-DD') VENC,
               TO_CHAR(A.MOV_DT_PRORROGADO,'YYYY-MM-DD') PRORR, A.MOV_RE_VALOR VALOR, A.SALDO_EM_ABERTO SALDO, SUBSTR(NVL(A.HCOB_ST_DESCRICAO, ''), 1, 40) FORMA, 'S' RECON, 0 PCC
          FROM MEGA.FIN_VW_CONTASRECEBER A, MEGA.GLO_AGENTES G
         WHERE ${w.join(' AND ')} AND G.AGN_TAB_IN_CODIGO (+) = 53 AND G.AGN_PAD_IN_CODIGO (+) = 1 AND G.AGN_IN_CODIGO (+) = A.AGN_IN_CODIGO
         ORDER BY NVL(A.MOV_DT_PRORROGADO, A.MOV_DT_VENCTO), A.MOV_ST_DOCUMENTO, A.MOV_ST_PARCELA
         FETCH FIRST 200 ROWS ONLY`)
      : await megaQuery(`
        SELECT A.ORG_IN_CODIGO ORG, A.FIL_IN_CODIGO FIL, A.MOV_TAB_IN_CODIGO TAB, A.MOV_SEQ_IN_CODIGO MSEQ, A.MOV_IN_NUMLANCTO LANC, A.MOV_ST_DOCUMENTO DOC, A.MOV_ST_PARCELA PARC,
               A.TPD_ST_CODIGO TPD, A.AGN_IN_CODIGO AGN, NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA) NOME, TO_CHAR(A.MOV_DT_DATADOCTO,'YYYY-MM-DD') EMISSAO, TO_CHAR(A.MOV_DT_VENCTO,'YYYY-MM-DD') VENC,
               TO_CHAR(A.MOV_DT_PRORROGADO,'YYYY-MM-DD') PRORR, A.MOV_RE_VALOR VALOR, A.SALDO_EM_ABERTO SALDO, '' FORMA, NVL(A.MOV_BO_TITRECONHECIDO, 'N') RECON,
               (SELECT NVL(SUM(NVL(F.FPA_RE_ALIQUOTAPIS, 0) + NVL(F.FPA_RE_ALIQUOTACOFINS, 0) + NVL(F.FPA_RE_ALIQUOTACSLL, 0)), 0)
                  FROM MEGA.FIN_CONTASPAGAR C, MEGA.FIN_FATURAPAGAR F
                 WHERE C.ORG_IN_CODIGO = A.ORG_IN_CODIGO AND C.MOV_TAB_IN_CODIGO = A.MOV_TAB_IN_CODIGO AND C.MOV_SEQ_IN_CODIGO = A.MOV_SEQ_IN_CODIGO AND C.MOV_IN_NUMLANCTO = A.MOV_IN_NUMLANCTO
                   AND F.ORG_TAB_IN_CODIGO = C.ORG_TAB_IN_CODIGO AND F.ORG_PAD_IN_CODIGO = C.ORG_PAD_IN_CODIGO AND F.ORG_IN_CODIGO = C.ORG_IN_CODIGO AND F.ORG_TAU_ST_CODIGO = C.ORG_TAU_ST_CODIGO
                   AND F.AGN_TAB_IN_CODIGO = C.AGN_TAB_IN_CODIGO AND F.AGN_PAD_IN_CODIGO = C.AGN_PAD_IN_CODIGO AND F.AGN_IN_CODIGO = C.AGN_IN_CODIGO AND F.AGN_TAU_ST_CODIGO = C.AGN_TAU_ST_CODIGO
                   AND F.FPA_TPD_ST_CODIGO = C.FPA_TPD_ST_CODIGO AND F.SER_TAB_IN_CODIGO = C.SER_TAB_IN_CODIGO AND F.SER_ST_CODIGO = C.SER_ST_CODIGO AND F.SER_IN_SEQUENCIA = C.SER_IN_SEQUENCIA
                   AND F.FPA_IN_NUMERO = C.FPA_IN_NUMERO AND F.FPA_IN_CONTADOR = C.FPA_IN_CONTADOR) PCC
          FROM MEGA.FIN_VW_CONTASPAGAR A, MEGA.GLO_AGENTES G
         WHERE ${w.join(' AND ')} AND G.AGN_TAB_IN_CODIGO (+) = 53 AND G.AGN_PAD_IN_CODIGO (+) = 1 AND G.AGN_IN_CODIGO (+) = A.AGN_IN_CODIGO
         ORDER BY NVL(A.MOV_DT_PRORROGADO, A.MOV_DT_VENCTO), A.MOV_ST_DOCUMENTO, A.MOV_ST_PARCELA
         FETCH FIRST 200 ROWS ONLY`);
    return { tipo, itens: rows.map(r => ({ org: num(r.ORG), fil: num(r.FIL), tab: num(r.TAB), mseq: num(r.MSEQ), lanc: num(r.LANC), doc: r.DOC || '', parcela: r.PARC || '', tpd: r.TPD || '',
      agn: num(r.AGN), nome: r.NOME || '', emissao: r.EMISSAO, venc: r.VENC, prorrogado: r.PRORR || null, valor: num(r.VALOR), saldo: num(r.SALDO), forma: r.FORMA || '',
      reconhecido: r.RECON === 'S', pcc: num(r.PCC) > 0 })) };
  });

  // -------- baixa do contas a receber (R) / pagamento do contas a pagar (P) com cheque: CCS_P_GFIN_CHQ_BAIXA (sql/53) -> CCS_P_BAIXA_CHEQUE do Mega
  app.post('/cheques/baixa', { ...guard, schema: { body: { type: 'object', required: ['tipo', 'org', 'fil', 'itens'], properties: {
      tipo: { type: 'string', enum: ['R', 'P'] }, org: { type: 'integer' }, fil: { type: 'integer' }, data: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, simular: { type: 'boolean' },
      itens: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', required: ['seq', 'lanc', 'valor'], properties: {
        seq: { type: 'integer', minimum: 1 }, tab: { type: 'integer' }, mseq: { type: 'integer' }, lanc: { type: 'integer', minimum: 1 }, valor: { type: 'number', exclusiveMinimum: 0 } } } } } } } },
    async (req, reply) => {
      if (!temModulo(req.user, MOD)) return nega(reply);
      const b = req.body; const c = ctxDe(req);
      const itens = b.itens.map(i => `${num(i.seq)}:${i.tab ? num(i.tab) : 352}:${i.mseq ? num(i.mseq) : ''}:${num(i.lanc)}:${num(i.valor).toFixed(2)}`).join(';');
      const tok = token();
      // [04/12/2026] a data da baixa do PAGAR e calculada no banco por cheque (GREATEST(hoje, Data Pre), sql/58): `data` da tela nao vale mais
      await megaExec(`BEGIN MEGA.CCS_P_GFIN_CHQ_BAIXA('${tok}', '${b.tipo}', ${num(b.org)}, ${num(b.fil)}, NULL, '${itens}', ${c.usu}, '${c.login}', '${b.simular ? 'S' : 'N'}'); END;`);
      const r = await resultado(tok);
      const tit = r.log_id ? await megaQuery(`SELECT T.CUS_IN_SEQUENCIA SEQ, T.MOV_ST_DOCUMENTO DOC, T.MOV_ST_PARCELA PARC, T.ORG_IN_CODIGO ORG, T.LGT_RE_VALOR VALOR, T.LANCTO_BAIXA REF, T.ACAOM_IN_SEQUENCIA ACAOM FROM MEGA.CCS_TB_GFIN_CHQ_LOG_TIT T WHERE T.LOG_IN_CODIGO = ${r.log_id} ORDER BY T.LGT_IN_CODIGO`) : [];
      return { ...r, titulos: tit.map(t => ({ seq: num(t.SEQ), doc: t.DOC, parcela: t.PARC, org: num(t.ORG), valor: num(t.VALOR), baixa: t.REF ? num(t.REF) : null, acaom: t.ACAOM ? num(t.ACAOM) : null })) };
    });

  // -------- historico das baixas/pagamentos feitos pelo Gestor
  app.get('/cheques/baixas', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const tipo = req.query?.tipo === 'P' ? 'PAGA_CP' : 'BAIXA_CR'; const dias = Math.min(Math.max(num(req.query?.dias) || 30, 1), 365);
    const rows = await megaQuery(`
      SELECT L.LOG_IN_CODIGO ID, L.LOG_CH_STATUS ST, TO_CHAR(L.LOG_DT_INCLUSAO,'YYYY-MM-DD HH24:MI') DT, L.USU_ST_LOGIN LOGIN, L.FIL_IN_CODIGO FIL, L.LOG_RE_VALOR VALOR, L.CHEQR_IN_CTRLBAIXA CTRL, SUBSTR(L.LOG_ST_MENSAGEM, 1, 300) MSG,
             (SELECT COUNT(*) FROM MEGA.CCS_TB_GFIN_CHQ_LOG_TIT T WHERE T.LOG_IN_CODIGO = L.LOG_IN_CODIGO) QT,
             (SELECT LISTAGG(T.CUS_IN_SEQUENCIA || '>' || T.MOV_ST_DOCUMENTO || '-' || T.MOV_ST_PARCELA || '=' || T.LGT_RE_VALOR, '; ') WITHIN GROUP (ORDER BY T.LGT_IN_CODIGO) FROM MEGA.CCS_TB_GFIN_CHQ_LOG_TIT T WHERE T.LOG_IN_CODIGO = L.LOG_IN_CODIGO) ITENS
        FROM MEGA.CCS_TB_GFIN_CHQ_LOG L
       WHERE L.LOG_ST_ACAO = '${tipo}' AND L.LOG_CH_STATUS IN ('B', 'E') AND L.LOG_DT_INCLUSAO >= TRUNC(SYSDATE) - ${dias}
       ORDER BY L.LOG_IN_CODIGO DESC FETCH FIRST 200 ROWS ONLY`);
    return { itens: rows.map(r => ({ id: num(r.ID), status: r.ST, dt: r.DT, login: r.LOGIN || '', fil: num(r.FIL), valor: num(r.VALOR), ctrl: r.CTRL ? num(r.CTRL) : null, mensagem: r.MSG || '', qt: num(r.QT), itens: r.ITENS || '' })) };
  });

  // -------- F4 deposito em conta propria: contas ativas do Gestor, lotes, criar, desfazer (sql/54; CHQ_DEP_MODO 0 = so registro)
  app.get('/cheques/contas', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    // [03/12/2026] opcao 2 do Alexandre: qualquer conta financeira do Mega, de qualquer organizacao ("cheques pro que depositam na oficial e
    // oficial que depositam na pro"). Contas do Baixar e Conciliar (gestor = true) primeiro: so elas conciliam o extrato pelo Gestor.
    // Fora delas: contas com movimento no ultimo ano (sem as paradas). A CCS_P_GFIN_CHQ_DEPOSITO valida em GLO_CONTASFIN (sql/57).
    const rows = await megaQuery(`
      SELECT C.AGN_IN_CODIGO AGN, NVL(K.FIL_IN_CODIGO, C.FIL_IN_CODIGO) FIL, SUBSTR(A.AGN_ST_NOME, 1, 60) NOME, CASE WHEN K.AGN_IN_CODIGO IS NOT NULL THEN 'S' ELSE 'N' END GESTOR
        FROM MEGA.GLO_CONTASFIN C
        JOIN MEGA.GLO_AGENTES A ON A.AGN_TAB_IN_CODIGO = C.AGN_TAB_IN_CODIGO AND A.AGN_PAD_IN_CODIGO = C.AGN_PAD_IN_CODIGO AND A.AGN_IN_CODIGO = C.AGN_IN_CODIGO
        LEFT JOIN MEGA.CCS_TB_GFIN_BXC_CONTA K ON K.AGN_IN_CODIGO = C.AGN_IN_CODIGO AND K.CTA_CH_ATIVA = 'S'
       WHERE C.AGN_TAB_IN_CODIGO = 53 AND C.AGN_PAD_IN_CODIGO = 1 AND C.AGN_TAU_ST_CODIGO = 'N'
         AND (K.AGN_IN_CODIGO IS NOT NULL OR EXISTS (SELECT 1 FROM MEGA.FIN_MOVIMENTO M WHERE M.AGN_IN_CODIGO = C.AGN_IN_CODIGO AND M.AGN_TAU_ST_CODIGO = 'N' AND M.MOV_DT_DATAINC >= SYSDATE - 365))
       ORDER BY CASE WHEN K.AGN_IN_CODIGO IS NOT NULL THEN 0 ELSE 1 END, NVL(K.FIL_IN_CODIGO, C.FIL_IN_CODIGO), C.AGN_IN_CODIGO`);
    return { itens: rows.map(r => ({ agn: num(r.AGN), fil: r.FIL ? num(r.FIL) : null, nome: r.NOME || '', gestor: r.GESTOR === 'S' })) };
  });

  app.get('/cheques/lotes', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const dias = Math.min(Math.max(num(req.query?.dias) || 60, 1), 730);
    const rows = await megaQuery(`
      SELECT L.LOTE_IN_CODIGO ID, L.ORG_IN_CODIGO ORG, L.FIL_IN_CODIGO FIL, L.CTA_AGN_IN_CODIGO CTA,
             (SELECT SUBSTR(MAX(A.AGN_ST_NOME), 1, 60) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = L.CTA_AGN_IN_CODIGO) CTA_NOME,
             TO_CHAR(L.LOTE_DT_DEPOSITO,'YYYY-MM-DD') DT, L.LOTE_IN_QTDE QT, L.LOTE_RE_VALOR VALOR, L.LOTE_CH_STATUS ST, L.LOTE_ST_OBS OBS, L.USU_ST_LOGIN LOGIN,
             TO_CHAR(L.LOTE_DT_INCLUSAO,'YYYY-MM-DD HH24:MI') DT_INC, L.DES_USU_ST_LOGIN DES_LOGIN, TO_CHAR(L.DES_DT,'YYYY-MM-DD HH24:MI') DES_DT, L.DES_ST_MOTIVO DES_MOTIVO,
             (SELECT COUNT(*) FROM MEGA.CCS_TB_GFIN_CHQ_LOTE_ITEM T, MEGA.CUS_FIN_CHEQUESCRE C WHERE T.LOTE_IN_CODIGO = L.LOTE_IN_CODIGO AND C.CUS_IN_SEQUENCIA = T.CUS_IN_SEQUENCIA AND C.CHEQR_CH_STATUS = 'D') DEVOLVIDOS
        FROM MEGA.CCS_TB_GFIN_CHQ_LOTE L
       WHERE L.LOTE_DT_INCLUSAO >= TRUNC(SYSDATE) - ${dias}
       ORDER BY L.LOTE_IN_CODIGO DESC FETCH FIRST 300 ROWS ONLY`);
    return { itens: rows.map(r => ({ id: num(r.ID), org: num(r.ORG), fil: num(r.FIL), cta: num(r.CTA), cta_nome: r.CTA_NOME || '', dt: r.DT, qt: num(r.QT), valor: num(r.VALOR), status: r.ST, obs: r.OBS || '',
      login: r.LOGIN || '', dt_inc: r.DT_INC, des_login: r.DES_LOGIN || '', des_dt: r.DES_DT || null, des_motivo: r.DES_MOTIVO || '', devolvidos: num(r.DEVOLVIDOS) })) };
  });

  app.get('/cheques/lotes/:id', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const id = num(req.params.id);
    const rows = await megaQuery(`
      SELECT T.CUS_IN_SEQUENCIA SEQ, T.LTI_RE_VALOR VALOR, TO_CHAR(T.LTI_DT_PRE,'YYYY-MM-DD') DT_PRE, V.NUMERO, V.BANCO, V.AGENCIA, V.CONTA, V.EMITENTE, V.AGN_NOME, V.STATUS, V.SITUACAO, V.LOTE
        FROM MEGA.CCS_TB_GFIN_CHQ_LOTE_ITEM T, MEGA.CCS_VW_GFIN_CHQ V WHERE T.LOTE_IN_CODIGO = ${id} AND V.SEQ (+) = T.CUS_IN_SEQUENCIA ORDER BY V.BANCO, V.NUMERO`);
    return { itens: rows.map(r => ({ seq: num(r.SEQ), valor: num(r.VALOR), dt_pre: r.DT_PRE || null, numero: r.NUMERO || '', banco: r.BANCO || '', agencia: r.AGENCIA || '', conta: r.CONTA || '', emitente: r.EMITENTE || '', agn_nome: r.AGN_NOME || '',
      status: r.STATUS || '', situacao: r.SITUACAO || '', lote_atual: r.LOTE ? num(r.LOTE) : null })) };
  });

  app.post('/cheques/lotes', { ...guard, schema: { body: { type: 'object', required: ['org', 'fil', 'cta', 'data', 'seqs'], properties: {
      org: { type: 'integer' }, fil: { type: 'integer' }, cta: { type: 'integer' }, data: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, obs: { type: 'string', maxLength: 400 },
      confirma_pre: { type: 'boolean' }, simular: { type: 'boolean' }, seqs: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'integer', minimum: 1 } } } } } },
    async (req, reply) => {
      if (!temModulo(req.user, MOD)) return nega(reply);
      const b = req.body; const c = ctxDe(req); const tok = token();
      await megaExec(`BEGIN MEGA.CCS_P_GFIN_CHQ_DEPOSITO('${tok}', ${num(b.org)}, ${num(b.fil)}, ${num(b.cta)}, ${dt(b.data)}, '${b.seqs.map(Number).join(',')}', '${b.confirma_pre ? 'S' : 'N'}', ${str(b.obs, 400)}, ${c.usu}, '${c.login}', '${b.simular ? 'S' : 'N'}'); END;`);
      const r = await resultado(tok);
      const lote = r.log_id ? (await megaQuery(`SELECT LOTE_IN_CODIGO L FROM MEGA.CCS_TB_GFIN_CHQ_LOG WHERE LOG_IN_CODIGO = ${r.log_id}`))[0]?.L : null;
      return { ...r, lote: lote ? num(lote) : null };
    });

  app.delete('/cheques/lotes/:id', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const id = num(req.params.id); const b = req.body || {}; const c = ctxDe(req);
    if (!id) return reply.code(400).send({ error: 'lote', message: 'Lote invalido.' });
    if (!ascii(b.motivo || '', 400)) return reply.code(400).send({ error: 'dados', message: 'Informe o motivo.' });
    const tok = token();
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_CHQ_DEP_DESFAZ('${tok}', ${id}, ${str(b.motivo, 400)}, ${c.usu}, '${c.login}'); END;`);
    return resultado(tok);
  });

  // -------- F5 devolucao: registrar (N), reapresentar (R) ou reabrir o contas a receber (A) - CCS_P_GFIN_CHQ_DEVOLUCAO (sql/55)
  app.post('/cheques/devolucao', { ...guard, schema: { body: { type: 'object', required: ['seq', 'alinea', 'acao'], properties: {
      seq: { type: 'integer', minimum: 1 }, data: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, alinea: { type: 'string', minLength: 1, maxLength: 5 },
      acao: { type: 'string', enum: ['A'] }, nova_pre: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, obs: { type: 'string', maxLength: 400 }, simular: { type: 'boolean' }, reabre_pag: { type: 'boolean' } } } } },
    async (req, reply) => {
      if (!temModulo(req.user, MOD)) return nega(reply);
      const b = req.body; const c = ctxDe(req); const tok = token();
      // [04/12/2026] Alexandre: devolucao SEMPRE reabre os titulos (acao A; schema so aceita A) e a alinea 11 nao e mais aceita
      if (String(b.alinea).trim() === '11') return reply.code(400).send({ error: 'dados', message: 'Alinea 11 nao e mais usada na devolucao: escolha outra alinea.' });
      await megaExec(`BEGIN MEGA.CCS_P_GFIN_CHQ_DEVOLUCAO('${tok}', ${num(b.seq)}, ${b.data ? dt(b.data) : 'TRUNC(SYSDATE)'}, '${ascii(b.alinea, 5)}', 'A', NULL, ${str(b.obs, 400)}, ${c.usu}, '${c.login}', '${b.simular ? 'S' : 'N'}', 'S'); END;`);   // [03/12/2026] P_REABRE_PAG (sql/56) | [04/12/2026] sempre S: devolucao sempre reabre o CP do repasse
      return resultado(tok);
    });

  app.get('/cheques/devolucoes', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const dias = Math.min(Math.max(num(req.query?.dias) || 90, 1), 730);
    const rows = await megaQuery(`
      SELECT D.DEV_IN_CODIGO ID, D.CUS_IN_SEQUENCIA SEQ, TO_CHAR(D.DEV_DT_DATA,'YYYY-MM-DD') DT, D.DEV_ST_ALINEA ALINEA, D.DEV_IN_APRESENT APRES, D.DEV_CH_ACAO ACAO, TO_CHAR(D.DEV_DT_NOVA_PRE,'YYYY-MM-DD') NOVA_PRE,
             D.LOTE_IN_CODIGO LOTE, D.DEV_IN_REABERTOS REAB, D.DEV_RE_REABERTO VREAB, SUBSTR(D.DEV_ST_TITULOS, 1, 400) TITULOS, SUBSTR(D.DEV_ST_PULADAS, 1, 300) PULADAS, D.DEV_ST_OBS OBS,
             D.USU_ST_LOGIN LOGIN, TO_CHAR(D.DEV_DT_INCLUSAO,'YYYY-MM-DD HH24:MI') DT_INC,
             V.NUMERO, V.BANCO, V.EMITENTE, V.AGN, V.AGN_NOME, V.VALOR, V.STATUS, V.SITUACAO, V.DEVOL, V.APRESENT APRES_ATUAL, V.FIL
        FROM MEGA.CCS_TB_GFIN_CHQ_DEV D, MEGA.CCS_VW_GFIN_CHQ V
       WHERE D.DEV_DT_INCLUSAO >= TRUNC(SYSDATE) - ${dias} AND V.SEQ (+) = D.CUS_IN_SEQUENCIA
       ORDER BY D.DEV_IN_CODIGO DESC FETCH FIRST 300 ROWS ONLY`);
    return { itens: rows.map(r => ({ id: num(r.ID), seq: num(r.SEQ), dt: r.DT, alinea: r.ALINEA || '', apres: num(r.APRES), acao: r.ACAO, nova_pre: r.NOVA_PRE || null, lote: r.LOTE ? num(r.LOTE) : null,
      reabertos: r.REAB != null && r.REAB !== '' ? num(r.REAB) : null, vreaberto: num(r.VREAB), titulos: r.TITULOS || '', puladas: r.PULADAS || '', obs: r.OBS || '', login: r.LOGIN || '', dt_inc: r.DT_INC,
      numero: r.NUMERO || '', banco: r.BANCO || '', emitente: r.EMITENTE || '', agn: num(r.AGN), agn_nome: r.AGN_NOME || '', valor: num(r.VALOR), status: r.STATUS || '', situacao: r.SITUACAO || '', devol: r.DEVOL || null, apres_atual: num(r.APRES_ATUAL), fil: num(r.FIL) })) };
  });

  // -------- detalhe
  app.get('/cheques/:seq', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const seq = num(req.params.seq);
    if (!seq) return reply.code(400).send({ error: 'seq_invalida', message: 'Sequencia invalida.' });
    const [chq, oco, logs, logMega, dep] = await Promise.all([
      megaQuery(`SELECT ${COLS} FROM MEGA.CCS_VW_GFIN_CHQ V WHERE V.SEQ = ${seq}`),
      megaQuery(`SELECT O.CUSO_IN_CODIGO ID, SUBSTR(O.CUSO_ST_OCORRENCIA, 1, 300) TEXTO, TO_CHAR(O.CUSO_DT_DATA,'YYYY-MM-DD HH24:MI') DT, O.CUSO_RE_VALOR VALOR, O.CUSO_ST_TPCONTA TPCONTA,
                         O.MOV_IN_NUMLANCTO TITULO, O.MOV_IN_NUMLANCTO_REF REF, O.CHEQR_IN_CTRLBAIXAREC CTRL_REC, O.CHEQR_IN_CTRLBAIXAPAG CTRL_PAG, O.CHEQ_ST_ESTORNO ESTORNO,
                         TO_CHAR(O.CUSO_DT_CHEQUE,'YYYY-MM-DD') DT_CHEQUE,
                         (SELECT MAX(M.FIL_IN_CODIGO) KEEP (DENSE_RANK FIRST ORDER BY CASE WHEN M.ORG_IN_CODIGO = O.ORG_IN_CODIGO THEN 0 ELSE 1 END) FROM MEGA.FIN_MOVIMENTO M
                           WHERE M.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO AND INSTR(O.CUSO_ST_OCORRENCIA, TRIM(M.MOV_ST_DOCUMENTO) || '-' || TRIM(M.MOV_ST_PARCELA)) > 0) FIL
                    FROM MEGA.CUS_FIN_CHEQUESCRE_OCO O WHERE O.CUS_IN_SEQUENCIA = ${seq} ORDER BY O.CUSO_IN_CODIGO`),   // [07/12/2026] FIL: filial do titulo (tela Devolucao). O repasse a fornecedor pode estar em OUTRA org (OCO da org 20 -> AP da org 30 fil 570):
                    // acha pelo lancamento + doc-parcela do texto, preferindo a mesma org (numero de lancamento repete entre orgs)
      megaQuery(`SELECT L.LOG_IN_CODIGO ID, L.LOG_ST_ACAO ACAO, L.LOG_CH_STATUS ST, TO_CHAR(L.LOG_DT_INCLUSAO,'YYYY-MM-DD HH24:MI') DT, L.USU_ST_LOGIN LOGIN, L.LOG_RE_VALOR VALOR,
                         SUBSTR(L.LOG_ST_MENSAGEM, 1, 300) MSG, SUBSTR(L.LOG_ST_DETALHE, 1, 600) DET, L.LOTE_IN_CODIGO LOTE
                    FROM MEGA.CCS_TB_GFIN_CHQ_LOG L WHERE L.CUS_IN_SEQUENCIA = ${seq} ORDER BY L.LOG_IN_CODIGO DESC`),
      megaQuery(`SELECT G.LOG_ST_OPERACAO OP, TO_CHAR(G.LOG_DT_DATA,'YYYY-MM-DD HH24:MI') DT, TO_CHAR(G.CHEQR_DT_DATA_OLD,'YYYY-MM-DD') DE, TO_CHAR(G.CHEQR_DT_DATA_NEW,'YYYY-MM-DD') PARA, G.USU_IN_CODIGO USU
                    FROM MEGA.CUS_FIN_CHEQUESCRE_LOG G WHERE G.CUS_IN_SEQUENCIA = ${seq} ORDER BY G.LOG_DT_DATA DESC FETCH FIRST 50 ROWS ONLY`),
      // [03/12/2026] Quality: "onde eu vejo em qual conta esse cheque foi depositado?" - conta, data e status do lote atual do cheque
      megaQuery(`SELECT L.LOTE_IN_CODIGO LOTE, L.CTA_AGN_IN_CODIGO CTA, (SELECT SUBSTR(MAX(A.AGN_ST_NOME), 1, 80) FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = L.CTA_AGN_IN_CODIGO) CTA_NOME,
                         TO_CHAR(L.LOTE_DT_DEPOSITO,'YYYY-MM-DD') DT, L.LOTE_CH_STATUS ST, L.USU_ST_LOGIN LOGIN
                    FROM MEGA.CCS_TB_GFIN_CHQ_LOTE L WHERE L.LOTE_IN_CODIGO = (SELECT MAX(V.LOTE) FROM MEGA.CCS_VW_GFIN_CHQ V WHERE V.SEQ = ${seq})`).catch(() => []),
    ]);
    if (!chq.length) return reply.code(404).send({ error: 'nao_encontrado', message: 'Cheque nao encontrado.' });
    return {
      cheque: mapa(chq[0]),
      ocorrencias: oco.map(r => ({ id: num(r.ID), texto: r.TEXTO || '', dt: r.DT, valor: num(r.VALOR), tpconta: r.TPCONTA || '', titulo: r.TITULO ? num(r.TITULO) : null, ref: r.REF ? num(r.REF) : null,
                                   ctrl: num(r.CTRL_REC) || num(r.CTRL_PAG) || null, estorno: r.ESTORNO === 'S', dt_cheque: r.DT_CHEQUE || null, fil: r.FIL ? num(r.FIL) : null })),
      logs: logs.map(r => ({ id: num(r.ID), acao: r.ACAO, status: r.ST, dt: r.DT, login: r.LOGIN || '', valor: num(r.VALOR), mensagem: r.MSG || '', detalhe: r.DET || '', lote: r.LOTE ? num(r.LOTE) : null })),
      log_mega: logMega.map(r => ({ op: r.OP, dt: r.DT, de: r.DE || null, para: r.PARA || null, usu: r.USU ? num(r.USU) : null })),
      deposito: dep[0] ? { lote: num(dep[0].LOTE), conta: num(dep[0].CTA), conta_nome: dep[0].CTA_NOME || '', data: dep[0].DT || null, status: dep[0].ST || '', login: dep[0].LOGIN || '' } : null,
    };
  });

  // -------- incluir
  app.post('/cheques', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const b = req.body || {}; const c = ctxDe(req);
    if (!isoDate(b.dt_pre)) return reply.code(400).send({ error: 'dados', message: 'Informe a Data Pre (bom para).' });
    if (b.dt_emissao && !isoDate(b.dt_emissao)) return reply.code(400).send({ error: 'dados', message: 'Data de emissao invalida.' });
    if (!(num(b.valor) > 0)) return reply.code(400).send({ error: 'dados', message: 'Informe o valor.' });
    if (!num(b.agn)) return reply.code(400).send({ error: 'dados', message: 'Escolha o cliente (agente).' });
    const tok = token();
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_CHQ_INCLUI('${tok}', ${num(b.org)}, ${num(b.fil)}, ${num(b.agn)}, ${str(b.banco, 32)}, ${str(b.agencia, 10)}, ${str(b.conta, 20)}, ${str(b.numero, 32)},
      ${dt(b.dt_pre)}, ${dt(b.dt_emissao)}, ${num(b.valor).toFixed(2)}, ${str(b.emitente, 50)}, ${str(b.cpfcnpj, 18)}, ${str(b.cmc7, 100)}, ${str(b.codbarras, 50)}, '${b.tipo === 'D' ? 'D' : 'C'}',
      ${str(b.obs, 400)}, ${c.usu}, '${c.login}', '${b.simular ? 'S' : 'N'}'); END;`);
    return resultado(tok);
  });

  // -------- alterar
  app.put('/cheques/:seq', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const seq = num(req.params.seq); const b = req.body || {}; const c = ctxDe(req);
    if (!seq) return reply.code(400).send({ error: 'seq_invalida', message: 'Sequencia invalida.' });
    if (!isoDate(b.dt_pre)) return reply.code(400).send({ error: 'dados', message: 'Informe a Data Pre (bom para).' });
    if (b.dt_emissao && !isoDate(b.dt_emissao)) return reply.code(400).send({ error: 'dados', message: 'Data de emissao invalida.' });
    const tok = token();
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_CHQ_ALTERA('${tok}', ${seq}, ${n(b.agn)}, ${str(b.banco, 32)}, ${str(b.agencia, 10)}, ${str(b.conta, 20)}, ${str(b.numero, 32)},
      ${dt(b.dt_pre)}, ${dt(b.dt_emissao)}, ${b.valor != null && b.valor !== '' ? num(b.valor).toFixed(2) : 'NULL'}, ${str(b.emitente, 50)}, ${str(b.cpfcnpj, 18)}, ${str(b.cmc7, 100)}, ${str(b.codbarras, 50)},
      ${str(b.obs, 400)}, ${c.usu}, '${c.login}', '${b.simular ? 'S' : 'N'}'); END;`);
    return resultado(tok);
  });

  // -------- excluir
  app.delete('/cheques/:seq', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const seq = num(req.params.seq); const b = req.body || {}; const c = ctxDe(req);
    if (!seq) return reply.code(400).send({ error: 'seq_invalida', message: 'Sequencia invalida.' });
    if (!ascii(b.motivo || '', 400)) return reply.code(400).send({ error: 'dados', message: 'Informe o motivo da exclusao.' });
    const tok = token();
    await megaExec(`BEGIN MEGA.CCS_P_GFIN_CHQ_EXCLUI('${tok}', ${seq}, ${str(b.motivo, 400)}, ${c.usu}, '${c.login}', 'N'); END;`);
    return resultado(tok);
  });
}
