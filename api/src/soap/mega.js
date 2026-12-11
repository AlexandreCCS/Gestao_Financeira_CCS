// [05/05/2026 - Alexandre Carvalho] Cliente SOAP do Mega Quality (apiquality1)
// Padrao igual aos demais portais CCS - sem MCP, sem axios, https nativo.
import https from 'node:https';

const HOST  = process.env.MEGA_SOAP_HOST  || 'apiquality1.ccstecno.com.br';
const PATH  = process.env.MEGA_SOAP_PATH  || '/webService.asmx';
const BANCO = process.env.MEGA_SOAP_BANCO || 'OCPDB493';
const USU   = process.env.MEGA_SOAP_USUARIO;
const SEN   = process.env.MEGA_SOAP_SENHA;

function escXml(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function envelope(op, sql) {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soap:Body>
    <tem:${op}>
      <tem:Banco>${escXml(BANCO)}</tem:Banco>
      <tem:Usuario>${escXml(USU)}</tem:Usuario>
      <tem:Senha>${escXml(SEN)}</tem:Senha>
      <tem:QuerySQL>${escXml(sql)}</tem:QuerySQL>
    </tem:${op}>
  </soap:Body>
</soap:Envelope>`;
}

function postSOAP(op, sql) {
  const body = envelope(op, sql);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: HOST, path: PATH, method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        'SOAPAction':   `http://tempuri.org/${op}`,
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 60_000
    }, res => {
      let chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('soap timeout')));
    req.write(body); req.end();
  });
}

function checkErr(xml) {
  const m = xml.match(/<(ERRO|MENSAGEM)>([\s\S]*?)<\/\1>/);
  if (!m) return null;
  const txt = m[2].trim();
  if (/^(OK|Sucesso|Success)/i.test(txt)) return null;
  return txt;
}

function parseRows(xml) {
  const err = checkErr(xml);
  if (err) {
    const e = new Error(err);
    e.oracle = true;
    throw e;
  }
  const rows = [];
  const re = /<Table[\s>][^>]*?>([\s\S]*?)<\/Table>/g;
  let m;
  while ((m = re.exec(xml))) {
    const o = {};
    const re2 = /<([^\/!?][^>]*?)>([\s\S]*?)<\/\1>/g;
    let f;
    while ((f = re2.exec(m[1]))) {
      o[f[1]] = f[2]
        .replace(/&lt;/g,'<').replace(/&gt;/g,'>')
        .replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
    }
    rows.push(o);
  }
  return rows;
}

export async function megaQuery(sql) {
  const xml = await postSOAP('GetDataSet', sql);
  return parseRows(xml);
}

export async function megaExec(plsql) {
  const xml = await postSOAP('ExecuteNonQuery', plsql);
  const err = checkErr(xml);
  if (err) {
    const e = new Error(err);
    e.oracle = true;
    throw e;
  }
  return true;
}

// Login Mega via MEGA.CCS_F_VALIDA_LOGIN_PRJ (wrapper compartilhado entre os portais).
// Function ja existe no banco - criada na implementacao do Projetos Quality.
// Retorno: '<STATUS>:<GRU_IN_CODIGO>'
//   N - normal/OK     I - senha invalida    E - usuario nao encontrado
//   B - bloqueado     T - senha expirada    G - eh um grupo
export async function loginMega(login, senha) {
  const loginEsc = String(login).replace(/'/g, "''");
  const senhaEsc = String(senha).replace(/'/g, "''");
  const sqlAuth = `SELECT MEGA.CCS_F_VALIDA_LOGIN_PRJ('${loginEsc}','${senhaEsc}') AS R FROM DUAL`;
  const rowsA = await megaQuery(sqlAuth);
  const r = String(rowsA[0]?.R || '');
  const [statusV, gruStr] = r.split(':');
  const gruIn = parseInt(gruStr || '0', 10);
  if (statusV === 'B') { const e = new Error('Usuario bloqueado'); e.statusCode = 401; throw e; }
  if (statusV === 'G') { const e = new Error('Voce esta logando como grupo, nao usuario'); e.statusCode = 401; throw e; }
  if (statusV === 'T') { const e = new Error('Senha expirada - troque pelo Mega'); e.statusCode = 401; throw e; }
  if (statusV !== 'N' || !gruIn) {
    const e = new Error('Login ou senha incorretos'); e.statusCode = 401; throw e;
  }
  // Busca dados completos + permissao especifica do Gestor Financeiro
  const sqlData = `SELECT U.GRU_IN_CODIGO, U.GRU_ST_NOME, U.GRU_ST_NOMECOMPLETO,
                          U.GRU_ST_EMAIL, U.GRU_ST_CELULAR, U.GRU_ST_AREA, U.GRU_ST_CARGO,
                          NVL(C.GRU_CH_GFIN_CCS, 'N') AS PERM_GFIN
                     FROM MEGA.GLO_GRUPO_USUARIO U,
                          MEGA.GLO_GRUPO_USUARIOCMPESP C
                    WHERE U.GRU_IN_CODIGO = ${gruIn}
                      AND U.GRU_IN_CODIGO = C.GRU_IN_CODIGO (+)`;
  const rowsD = await megaQuery(sqlData);
  if (rowsD.length === 0) {
    const e = new Error('Usuario validado mas nao encontrado em GLO_GRUPO_USUARIO'); e.statusCode = 500; throw e;
  }
  return rowsD[0];
}

// [14/05/2026 - Alexandre Carvalho] Modulos que o usuario enxerga no portal.
// Admin (perm='A') ve todos os modulos ativos; usuario ('U') so os liberados
// em CCS_TB_GFIN_PERM_USU. Retorna [{codigo,nome,ordem}].
export async function getModulosUsuario(gruIn, perm) {
  const sql = perm === 'A'
    ? `SELECT M.MOD_ST_CODIGO, M.MOD_ST_NOME, M.MOD_IN_ORDEM
         FROM MEGA.CCS_TB_GFIN_MODULO M
        WHERE M.MOD_CH_ATIVO = 'S'
        ORDER BY M.MOD_IN_ORDEM`
    : `SELECT M.MOD_ST_CODIGO, M.MOD_ST_NOME, M.MOD_IN_ORDEM
         FROM MEGA.CCS_TB_GFIN_MODULO   M,
              MEGA.CCS_TB_GFIN_PERM_USU P
        WHERE P.MOD_ST_CODIGO = M.MOD_ST_CODIGO
          AND M.MOD_CH_ATIVO  = 'S'
          AND P.GRU_IN_CODIGO = ${Number(gruIn)}
        ORDER BY M.MOD_IN_ORDEM`;
  const rows = await megaQuery(sql);
  return rows.map(r => ({
    codigo: r.MOD_ST_CODIGO,
    nome:   r.MOD_ST_NOME,
    ordem:  Number(r.MOD_IN_ORDEM)
  }));
}

// [11/12/2026 - RONALDO FAJAN] Login pelo Portal de Dados Quality (telas do Gestor migradas para o portal, grupo "Gestor
// Financeiro"). Ali quem manda e o Controle de Acesso do PORTAL (MEGA.CCS_TB_BI_IND_ACESSO, telas 'gfin_*'), nao o
// GRU_CH_GFIN_CCS / CCS_TB_GFIN_PERM_USU do Gestor. Cada tela do portal vira o modulo do Gestor que as rotas conferem
// (temModulo); 'gfin_bxc_config' da o administrador SO de Baixas/Conciliacao e PIX (admMods), nunca o perm 'A' do Gestor.
// Ordem importa: o primeiro prefixo que casar vence.
// [11/12/2026 - RONALDO FAJAN] + Liberacao e Frete. 'gfin_lib_encargos' = o modulo LIBERA_ENCARGOS inteiro, como no Gestor:
// a tela Liberacao de Encargos E mudar juros/multa/desconto na baixa sem pedir (substitui a 'gfin_bxc_encargos').
const PORTAL_TELA_MODULO = [
  ['gfin_chq',             'CHEQUES'],             // gfin_chq, gfin_chq_painel, _baixar_cr, _pagar_cp, _depositos, _devolucoes
  ['gfin_bxc_calculadora', 'CALC_JUROS'],
  ['gfin_bxc_pix',         'PIX_CONCILIA'],
  ['gfin_bxc',             'BAIXAS_CONCILIACAO'],  // gfin_bxc_conciliacao, _cartao, _baixar, _extrato, _config
  ['gfin_lib_agentes',     'LIBERACAO_AGENTES'],
  ['gfin_lib_encargos',    'LIBERA_ENCARGOS'],
  ['gfin_lib',             'LIBERACAO_BAIXA'],     // gfin_lib_baixa, _excalt, _forma, _baixa_param
  ['gfin_frete',           'FRETE'],               // gfin_frete_aprov
];
// Tela do portal que faz a pessoa administrador de modulos do Gestor (admMods; o perm 'A' do Gestor nunca vem do portal).
const PORTAL_ADMIN = [
  ['gfin_bxc_config',      ['BAIXAS_CONCILIACAO', 'PIX_CONCILIA']],
  ['gfin_lib_baixa_param', ['LIBERACAO_BAIXA']],   // salvar os parametros da Liberacao de Data de Baixa
];

// Telas 'gfin_*' do usuario no portal -> { modulos: [{codigo,nome,ordem}], admMods: [...], telas: [...] }.
export async function getAcessoPortal(gruIn) {
  const rows = await megaQuery(`SELECT A.TELA
                                  FROM MEGA.CCS_TB_BI_IND_ACESSO A
                                 WHERE A.GRU_IN_CODIGO = ${Number(gruIn)}
                                   AND SUBSTR(A.TELA, 1, 5) = 'gfin_'`);
  const telas = rows.map(r => String(r.TELA));
  const cods = new Set();
  for (const t of telas) {
    const m = PORTAL_TELA_MODULO.find(([p]) => t.startsWith(p));
    if (m) cods.add(m[1]);
  }
  const admMods = [...new Set(PORTAL_ADMIN.filter(([t]) => telas.includes(t)).flatMap(([, mods]) => mods))];
  return { telas, admMods, modulos: [...cods].map((codigo, i) => ({ codigo, nome: codigo, ordem: i + 1 })) };
}
