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
       V.APRESENT, V.DEVOL, V.LOTE, V.OBS, V.QT_OCO, SUBSTR(V.ULT_OCO,1,160) ULT_OCO, TO_CHAR(V.ULT_OCO_DT,'YYYY-MM-DD HH24:MI') ULT_OCO_DT, V.SIT_CR, V.SITUACAO`;

const mapa = r => ({
  seq: num(r.SEQ), org: num(r.ORG), fil: num(r.FIL), agn: num(r.AGN), agn_nome: r.AGN_NOME || '', agn_fantasia: r.AGN_FANTASIA || '', agn_cgc: r.AGN_CGC || '',
  banco: r.BANCO || '', banco_nome: r.BANCO_NOME || '', agencia: r.AGENCIA || '', conta: r.CONTA || '', numero: r.NUMERO || '',
  dt_cadastro: r.DT_CADASTRO || null, dt_pre: r.DT_PRE || null, dt_emissao: r.DT_EMISSAO || null,
  valor: num(r.VALOR), saldo_rec: num(r.SALDO_REC), saldo_pag: num(r.SALDO_PAG), terceiro: r.TERCEIRO || '', emitente: r.EMITENTE || '', cpfcnpj: r.CPFCNPJ || '',
  status: r.STATUS || '', status_txt: r.STATUS_TXT || '', tipo: r.TIPO || 'C', codbarras: r.CODBARRAS || '', cmc7: r.CMC7 || '', troca_seq: r.TROCA_SEQ ? num(r.TROCA_SEQ) : null,
  rep: r.REP ? num(r.REP) : null, cpa_agn: r.CPA_AGN ? num(r.CPA_AGN) : null, inc_usu: r.INC_USU ? num(r.INC_USU) : null, dt_inc: r.DT_INC || null, alt_usu: r.ALT_USU ? num(r.ALT_USU) : null, dt_alt: r.DT_ALT || null,
  apresent: num(r.APRESENT) || 1, devol: r.DEVOL || null, lote: r.LOTE ? num(r.LOTE) : null, obs: r.OBS || '',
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
    const cod = /^\d+$/.test(q) ? Number(q) : null;
    const dig = q.replace(/\D/g, '');
    const rows = await megaQuery(`
      SELECT A.AGN_IN_CODIGO ID, SUBSTR(A.AGN_ST_NOME, 1, 60) NOME, SUBSTR(A.AGN_ST_FANTASIA, 1, 40) FANT, A.AGN_ST_CGC CGC
        FROM MEGA.GLO_AGENTES A
       WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1
         AND EXISTS (SELECT 1 FROM MEGA.GLO_AGENTES_ID I WHERE I.AGN_TAB_IN_CODIGO = 53 AND I.AGN_IN_CODIGO = A.AGN_IN_CODIGO AND I.AGN_TAU_ST_CODIGO = 'C')
         AND (UPPER(A.AGN_ST_NOME) LIKE '%${q}%' OR UPPER(A.AGN_ST_FANTASIA) LIKE '%${q}%'
              ${cod ? `OR A.AGN_IN_CODIGO = ${cod}` : ''} ${dig.length >= 5 ? `OR REPLACE(REPLACE(REPLACE(A.AGN_ST_CGC, '.', ''), '/', ''), '-', '') LIKE '%${dig}%'` : ''})
       ORDER BY CASE WHEN UPPER(A.AGN_ST_NOME) LIKE '${q}%' THEN 0 ELSE 1 END, A.AGN_ST_NOME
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
    if (p.com_saldo === '1') w.push(`V.SALDO_PAG > 0`);
    if (p.seq) w.push(`V.SEQ = ${num(p.seq)}`);
    const q = ascii(p.q || '', 60).toUpperCase();
    if (q) {
      const dig = q.replace(/\D/g, '');
      w.push(`(UPPER(V.EMITENTE) LIKE '%${q}%' OR UPPER(V.AGN_NOME) LIKE '%${q}%' OR UPPER(V.AGN_FANTASIA) LIKE '%${q}%'
               ${dig ? `OR LTRIM(V.NUMERO, '0') LIKE '%${dig.replace(/^0+/, '')}%' OR V.CONTA LIKE '%${dig}%' OR V.SEQ = ${Number(dig) || 0}` : ''})`);
    }
    const limite = Math.min(Math.max(num(p.limite) || 300, 50), 2000);
    const rows = await megaQuery(`
      SELECT ${COLS}, COUNT(*) OVER () TOTAL
        FROM MEGA.CCS_VW_GFIN_CHQ V
       ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
       ORDER BY V.DT_PRE DESC, V.SEQ DESC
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

  // -------- detalhe
  app.get('/cheques/:seq', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return nega(reply);
    const seq = num(req.params.seq);
    if (!seq) return reply.code(400).send({ error: 'seq_invalida', message: 'Sequencia invalida.' });
    const [chq, oco, logs, logMega] = await Promise.all([
      megaQuery(`SELECT ${COLS} FROM MEGA.CCS_VW_GFIN_CHQ V WHERE V.SEQ = ${seq}`),
      megaQuery(`SELECT O.CUSO_IN_CODIGO ID, SUBSTR(O.CUSO_ST_OCORRENCIA, 1, 300) TEXTO, TO_CHAR(O.CUSO_DT_DATA,'YYYY-MM-DD HH24:MI') DT, O.CUSO_RE_VALOR VALOR, O.CUSO_ST_TPCONTA TPCONTA,
                         O.MOV_IN_NUMLANCTO TITULO, O.MOV_IN_NUMLANCTO_REF REF, O.CHEQR_IN_CTRLBAIXAREC CTRL_REC, O.CHEQR_IN_CTRLBAIXAPAG CTRL_PAG, O.CHEQ_ST_ESTORNO ESTORNO,
                         TO_CHAR(O.CUSO_DT_CHEQUE,'YYYY-MM-DD') DT_CHEQUE
                    FROM MEGA.CUS_FIN_CHEQUESCRE_OCO O WHERE O.CUS_IN_SEQUENCIA = ${seq} ORDER BY O.CUSO_IN_CODIGO`),
      megaQuery(`SELECT L.LOG_IN_CODIGO ID, L.LOG_ST_ACAO ACAO, L.LOG_CH_STATUS ST, TO_CHAR(L.LOG_DT_INCLUSAO,'YYYY-MM-DD HH24:MI') DT, L.USU_ST_LOGIN LOGIN, L.LOG_RE_VALOR VALOR,
                         SUBSTR(L.LOG_ST_MENSAGEM, 1, 300) MSG, SUBSTR(L.LOG_ST_DETALHE, 1, 600) DET, L.LOTE_IN_CODIGO LOTE
                    FROM MEGA.CCS_TB_GFIN_CHQ_LOG L WHERE L.CUS_IN_SEQUENCIA = ${seq} ORDER BY L.LOG_IN_CODIGO DESC`),
      megaQuery(`SELECT G.LOG_ST_OPERACAO OP, TO_CHAR(G.LOG_DT_DATA,'YYYY-MM-DD HH24:MI') DT, TO_CHAR(G.CHEQR_DT_DATA_OLD,'YYYY-MM-DD') DE, TO_CHAR(G.CHEQR_DT_DATA_NEW,'YYYY-MM-DD') PARA, G.USU_IN_CODIGO USU
                    FROM MEGA.CUS_FIN_CHEQUESCRE_LOG G WHERE G.CUS_IN_SEQUENCIA = ${seq} ORDER BY G.LOG_DT_DATA DESC FETCH FIRST 50 ROWS ONLY`),
    ]);
    if (!chq.length) return reply.code(404).send({ error: 'nao_encontrado', message: 'Cheque nao encontrado.' });
    return {
      cheque: mapa(chq[0]),
      ocorrencias: oco.map(r => ({ id: num(r.ID), texto: r.TEXTO || '', dt: r.DT, valor: num(r.VALOR), tpconta: r.TPCONTA || '', titulo: r.TITULO ? num(r.TITULO) : null, ref: r.REF ? num(r.REF) : null,
                                   ctrl: num(r.CTRL_REC) || num(r.CTRL_PAG) || null, estorno: r.ESTORNO === 'S', dt_cheque: r.DT_CHEQUE || null })),
      logs: logs.map(r => ({ id: num(r.ID), acao: r.ACAO, status: r.ST, dt: r.DT, login: r.LOGIN || '', valor: num(r.VALOR), mensagem: r.MSG || '', detalhe: r.DET || '', lote: r.LOTE ? num(r.LOTE) : null })),
      log_mega: logMega.map(r => ({ op: r.OP, dt: r.DT, de: r.DE || null, para: r.PARA || null, usu: r.USU ? num(r.USU) : null })),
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
