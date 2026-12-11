// [02/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Cheques › CHEQUES (F1 cadastro e consulta). Substitui a consulta e o cadastro da
// customizacao "Cadastro de Cheque" do Mega: mesma tabela (CUS_FIN_CHEQUESCRE), mesmas colunas, grade com filtros, inclusao com leitura
// do CMC7, edicao (travada para cheque com movimentacao), exclusao (so sem movimentacao) e historico (ocorrencias do Mega + log do Gestor).
// Toda gravacao passa por "Simular" antes (procedures CCS_P_GFIN_CHQ_* com P_SIMULAR). Nada aqui baixa, repassa ou deposita: fases F2-F5.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, RefreshCw, Loader2, X, Pencil, Trash2, History, AlertTriangle, CheckCircle2, Info, Download } from 'lucide-react';
import * as XLSX from 'xlsx';
import { api } from '../../api/client';
import { useFiltroColunas, alineaTxt } from './filtroColunas.jsx';

const fmt   = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN  = v => Number(v || 0).toLocaleString('pt-BR');
const fmtBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const fmtHr = s => (s ? `${fmtBr(s)} ${String(s).slice(11, 16)}` : '—');
const hojeIso = () => new Date().toISOString().slice(0, 10);

export const SIT = {
  A_COMPENSAR:     ['Na carteira · pré-datado',     'bg-amber-900/40 text-amber-200'],
  DISPONIVEL:      ['Na carteira · pode depositar', 'bg-emerald-900/40 text-emerald-200'],
  REPASSADO:       ['Repassado a fornecedor',       'bg-sky-900/40 text-sky-200'],
  REPASSE_PARCIAL: ['Repasse parcial',              'bg-sky-900/40 text-sky-200'],
  DEPOSITADO:      ['Depositado',                   'bg-indigo-900/40 text-indigo-200'],
  DEVOLVIDO:       ['Devolvido',                    'bg-rose-900/40 text-rose-200'],
  REAPRESENTADO:   ['Reapresentado',                'bg-orange-900/40 text-orange-200'],
};
export const SITCR = {
  SEM_BAIXA: ['CR em aberto', 'text-gray-400'],
  PARCIAL:   ['CR parcial',   'text-amber-300'],
  BAIXADO:   ['CR baixado',   'text-emerald-300'],
};
export const Badge = ({ sit }) => { const s = SIT[sit] || [sit, 'bg-ink-700 text-gray-300']; return <span className={`inline-block px-2 py-0.5 rounded text-[11px] whitespace-nowrap ${s[1]}`}>{s[0]}</span>; };

// CMC7 brasileiro (30 digitos): campo 1 = banco(3) + agencia(4) + dv; campo 2 = compensacao(3) + numero do cheque(6) + dv;
// campo 3 = conta (os 10 do meio) + dv. O codigo de barras gravado pelo Mega e o proprio CMC7 com < > ; (ex.: <00126531<0188500975>212002090665;).
// A conta nem sempre bate com a digitada no Mega (cada banco formata diferente): preenche e o usuario confere.
export function parseCmc7(s) {
  const d = String(s || '').replace(/\D/g, '');
  if (d.length < 30) return null;
  const c1 = d.slice(0, 8), c2 = d.slice(8, 18), c3 = d.slice(18, 30);
  return { banco: c1.slice(0, 3), agencia: c1.slice(3, 7), numero: c2.slice(3, 9), conta: c3.slice(1, 11).replace(/^0+/, '') };
}
const cmc7Formatado = d => { const x = String(d || '').replace(/\D/g, ''); return x.length >= 30 ? `<${x.slice(0, 8)}<${x.slice(8, 18)}>${x.slice(18, 30)}:` : String(d || ''); };

function AgenteBusca({ value, nome, onChange }) {
  const [q, setQ] = useState(''); const [itens, setItens] = useState([]); const [aberto, setAberto] = useState(false); const [busy, setBusy] = useState(false);
  const t = useRef(null);
  useEffect(() => {
    if (!aberto) return;
    clearTimeout(t.current);
    if (q.trim().length < 2) { setItens([]); return; }
    t.current = setTimeout(() => { setBusy(true); api.chqAgentes(q.trim()).then(r => setItens(r.itens || [])).catch(() => setItens([])).finally(() => setBusy(false)); }, 350);
    return () => clearTimeout(t.current);
  }, [q, aberto]);
  if (value && !aberto) return (
    <div className="flex items-center gap-2 input"><span className="flex-1 truncate text-gray-100">{value} · {nome}</span><button type="button" className="text-gray-500 hover:text-gray-200" onClick={() => { onChange(null, ''); setQ(''); setAberto(true); }}><X size={14} /></button></div>
  );
  return (
    <div className="relative">
      <div className="flex items-center gap-2 input"><Search size={14} className="text-gray-500" /><input className="flex-1 bg-transparent outline-none" placeholder="nome, fantasia, CNPJ ou código do cliente" value={q} onChange={e => { setQ(e.target.value); setAberto(true); }} onFocus={() => setAberto(true)} />{busy && <Loader2 size={14} className="animate-spin text-gray-500" />}</div>
      {aberto && itens.length > 0 && (
        <div className="absolute z-20 mt-1 w-full max-h-64 overflow-auto rounded-lg bg-ink-900 border border-ink-700 shadow-xl">
          {itens.map(a => <button type="button" key={a.id} className="w-full text-left px-3 py-2 text-sm hover:bg-ink-800" onClick={() => { onChange(a.id, a.nome); setAberto(false); }}>
            <div className="text-gray-100">{a.nome}</div><div className="text-[11px] text-gray-500">{a.id}{a.fantasia && a.fantasia !== a.nome ? ` · ${a.fantasia}` : ''}{a.cgc ? ` · ${a.cgc}` : ''}</div></button>)}
        </div>)}
    </div>
  );
}

const vazio = (fil) => ({ org: fil?.org || 20, fil: fil?.fil || 700, agn: null, agn_nome: '', cmc7: '', banco: '', agencia: '', conta: '', numero: '', dt_emissao: hojeIso(), dt_pre: '', valor: '', emitente: '', cpfcnpj: '', tipo: 'C', obs: '' });

// [03/12/2026] rotulo do campo FORA do Formulario: definido dentro, cada letra recriava o componente, o input era montado de novo
// e perdia o foco (Quality: "tenho que clicar de novo a cada numero" no Banco/Agencia/Conta do Novo cheque).
const L = ({ k, children }) => <label className="text-xs text-gray-400 space-y-1 block"><span>{k}</span>{children}</label>;

function Formulario({ inicial, filiais, travado, onFechar, onGravado }) {
  const [f, setF] = useState(inicial);
  const [sim, setSim] = useState(null);          // resultado da simulacao
  const [rodando, setRodando] = useState(false);
  const [erro, setErro] = useState('');
  const set = (k, v) => { setF(x => ({ ...x, [k]: v })); setSim(null); };
  const lerCmc7 = v => { set('cmc7', v); const p = parseCmc7(v); if (p && !travado) setF(x => ({ ...x, cmc7: v, banco: p.banco, agencia: p.agencia, numero: p.numero, conta: x.conta || p.conta })); };
  const corpo = () => ({ ...f, valor: Number(String(f.valor).replace(',', '.')), codbarras: f.cmc7 ? cmc7Formatado(f.cmc7) : (f.codbarras || ''), agn: f.agn });
  async function rodar(simular) {
    setRodando(true); setErro('');
    try {
      const r = f.seq ? await api.chqAlterar(f.seq, { ...corpo(), simular }) : await api.chqIncluir({ ...corpo(), simular });
      if (simular) { setSim(r); setRodando(false); return r; }
      else if (r.status === 'B') onGravado(r);
      else setErro(r.mensagem || 'Recusado.');
    } catch (e) { setErro(e.detalhe || e.message || 'Falha ao gravar.'); }
    setRodando(false);
    return null;
  }
  // [03/12/2026] Quality: "Gravar cheque nao esta funcionando" - o botao so liberava depois do Simular e parecia ativo (verde) mesmo travado.
  // Agora Gravar valida (simula) e, se o Mega aceitar, grava no mesmo clique; se recusar, mostra o motivo e nao grava.
  async function gravar() {
    const v = sim && sim.status === 'S' ? sim : await rodar(true);
    if (v && v.status === 'S') await rodar(false);
  }
  return (
    <div className="fixed inset-0 z-30 bg-black/60 flex items-start justify-center overflow-auto p-4" onMouseDown={e => { if (e.target === e.currentTarget) onFechar(); }}>
      <div className="card w-full max-w-3xl p-6 space-y-4 mt-6">
        <div className="flex items-start gap-3">
          <div className="flex-1"><h2 className="text-lg font-semibold text-gray-100">{f.seq ? `Cheque ${f.seq}` : 'Novo cheque'}</h2>
            <p className="text-xs text-gray-500">{travado ? 'Cheque com movimentação: só Data Pré, emissão, emitente, CPF/CNPJ e observação podem mudar.' : 'Grava na mesma tabela da tela do Mega. Simule antes de gravar.'}</p></div>
          <button className="btn-ghost text-xs" onClick={onFechar}><X size={14} /></button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <L k="Filial"><select className="input" disabled={!!f.seq} value={`${f.org}/${f.fil}`} onChange={e => { const [o, fl] = e.target.value.split('/').map(Number); setF(x => ({ ...x, org: o, fil: fl })); }}>
            {filiais.map(x => <option key={`${x.org}/${x.fil}`} value={`${x.org}/${x.fil}`}>{x.fil} · {x.nome}</option>)}</select></L>
          <div className="md:col-span-2"><L k="Cliente (agente do cheque)"><AgenteBusca value={travado ? f.agn : f.agn} nome={f.agn_nome} onChange={travado ? () => {} : (id, nome) => setF(x => ({ ...x, agn: id, agn_nome: nome }))} /></L></div>
          <div className="md:col-span-3"><L k="CMC7 / código de barras (leitora): preenche banco, agência, número e conta"><input className="input font-mono" disabled={travado} placeholder="<00126531<0188500975>212002090665:" value={f.cmc7} onChange={e => lerCmc7(e.target.value)} /></L></div>
          <L k="Banco"><input className="input" disabled={travado} value={f.banco} onChange={e => set('banco', e.target.value)} placeholder="001" /></L>
          <L k="Agência"><input className="input" disabled={travado} value={f.agencia} onChange={e => set('agencia', e.target.value)} /></L>
          <L k="Conta"><input className="input" disabled={travado} value={f.conta} onChange={e => set('conta', e.target.value)} /></L>
          <L k="Número do cheque"><input className="input" disabled={travado} value={f.numero} onChange={e => set('numero', e.target.value)} /></L>
          <L k="Valor"><input className="input" type="number" step="0.01" min="0.01" disabled={travado} value={f.valor} onChange={e => set('valor', e.target.value)} /></L>
          <L k="Tipo"><select className="input" disabled={travado || !!f.seq} value={f.tipo} onChange={e => set('tipo', e.target.value)}><option value="C">Cheque</option><option value="D">Dinheiro</option></select></L>
          <L k="Emissão (data escrita no cheque)"><input className="input" type="date" value={f.dt_emissao || ''} onChange={e => set('dt_emissao', e.target.value)} /></L>
          <L k="Data Pré (bom para)"><input className="input" type="date" value={f.dt_pre || ''} onChange={e => set('dt_pre', e.target.value)} /></L>
          <L k="CPF/CNPJ do emitente"><input className="input" value={f.cpfcnpj} onChange={e => set('cpfcnpj', e.target.value)} /></L>
          <div className="md:col-span-2"><L k="Emitente (nome no cheque)"><input className="input" maxLength={50} value={f.emitente} onChange={e => set('emitente', e.target.value)} /></L></div>
          <L k="Observação"><input className="input" maxLength={400} value={f.obs} onChange={e => set('obs', e.target.value)} /></L>
        </div>
        {sim && <div className={`text-sm rounded-lg p-3 flex items-start gap-2 ${sim.status === 'S' ? 'bg-emerald-900/30 text-emerald-200' : 'bg-rose-900/40 text-rose-200'}`}>{sim.status === 'S' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}<span>{sim.mensagem}</span></div>}
        {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3">{erro}</div>}
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost text-xs" disabled={rodando} onClick={onFechar}>Cancelar</button>
          <button className="btn-ghost text-xs" disabled={rodando} onClick={() => rodar(true)}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} Simular</button>
          <button className="btn-prim text-xs disabled:opacity-50" disabled={rodando} title="Valida no Mega e grava" onClick={gravar}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} {f.seq ? 'Gravar alteração' : 'Gravar cheque'}</button>
        </div>
      </div>
    </div>
  );
}

function Detalhe({ seq, filiais, onFechar, onMudou }) {
  const [d, setD] = useState(null); const [erro, setErro] = useState(''); const [editar, setEditar] = useState(false);
  const [excluir, setExcluir] = useState(null); const [rodando, setRodando] = useState(false);
  const carregar = () => api.chqDetalhe(seq).then(setD).catch(e => setErro(e.detalhe || e.message));
  useEffect(() => { setD(null); carregar(); }, [seq]);
  const c = d?.cheque;
  const travado = !!c && (c.qt_oco > 0 || c.status === 'D' || c.saldo_rec !== c.valor || c.saldo_pag !== c.valor || !!c.lote);
  async function confirmarExclusao() {
    setRodando(true);
    try { const r = await api.chqExcluir(seq, excluir); if (r.status === 'B') { onMudou(); onFechar(); } else setErro(r.mensagem); } catch (e) { setErro(e.detalhe || e.message); }
    setRodando(false);
  }
  return (
    <div className="fixed inset-0 z-20 bg-black/50 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) onFechar(); }}>
      <div className="w-full max-w-2xl h-full overflow-auto bg-ink-900 border-l border-ink-700 p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 className="text-lg font-semibold text-gray-100">Cheque {seq}{c ? <span className="ml-2 font-mono text-gray-400 text-sm">{c.banco}/{c.agencia}/{c.conta} nº {c.numero}</span> : null}</h2>
            {c && <div className="mt-1 flex flex-wrap gap-2 items-center"><Badge sit={c.situacao} /><span className={`text-xs ${SITCR[c.sit_cr]?.[1]}`}>{SITCR[c.sit_cr]?.[0]}</span><span className="text-xs text-gray-500">status Mega {c.status}{c.status_txt ? ` · ${c.status_txt}` : ''}</span></div>}
          </div>
          <button className="btn-ghost text-xs" onClick={onFechar}><X size={14} /></button>
        </div>
        {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3">{erro}</div>}
        {!d && !erro && <div className="text-sm text-gray-400 flex items-center gap-2 py-10 justify-center"><Loader2 size={16} className="animate-spin" /> carregando…</div>}
        {c && (<>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
            {[['Filial', `${c.fil}`], ['Cliente', `${c.agn} · ${c.agn_nome}`], ['Emitente', c.emitente || '—'], ['CPF/CNPJ', c.cpfcnpj || '—'],
              ['Valor', fmt(c.valor)], ['Saldo a receber', fmt(c.saldo_rec)], ['Saldo a pagar', fmt(c.saldo_pag)],
              ['Emissão', fmtBr(c.dt_emissao)], ['Data Pré', fmtBr(c.dt_pre)], ['Cadastro (Mega)', fmtBr(c.dt_cadastro)], ['Banco', `${c.banco} ${c.banco_nome || ''}`],
              ['Tipo', c.tipo === 'D' ? 'Dinheiro' : 'Cheque'], ['Apresentações', fmtN(c.apresent)], ['Depositado em', d.deposito ? `${d.deposito.conta} · ${d.deposito.conta_nome} · ${fmtBr(d.deposito.data)} (lote ${d.deposito.lote})` : (c.lote ? `lote ${c.lote}` : '—')], ['Incluído', `${fmtHr(c.dt_inc)} (usu ${c.inc_usu || '?'})`],
              ['Alterado', `${fmtHr(c.dt_alt)} (usu ${c.alt_usu || '?'})`], ['Obs', c.obs || '—']].map(([k, v]) => (
              <div key={k} className="card p-3"><div className="text-[11px] uppercase tracking-wider text-gray-500">{k}</div><div className="text-gray-100 break-words">{v}</div></div>))}
          </div>
          {d.deposito && <div className="text-sm rounded-lg px-3 py-2 bg-sky-900/30 border border-sky-700/40 text-sky-100">Depositado na conta <b>{d.deposito.conta} · {d.deposito.conta_nome}</b> em {fmtBr(d.deposito.data)} · lote {d.deposito.lote}{d.deposito.login ? ` · por ${d.deposito.login}` : ''}</div>}
          {c.codbarras && <div className="text-xs text-gray-500 font-mono">código de barras: {c.codbarras}</div>}
          <div className="flex gap-2">
            <button className="btn-prim text-xs py-1.5" onClick={() => setEditar(true)}><Pencil size={13} /> Editar</button>
            {!travado && excluir === null && <button className="btn-ghost text-xs py-1.5" onClick={() => setExcluir('')}><Trash2 size={13} /> Excluir</button>}
            {travado && <span className="text-xs text-gray-500 flex items-center gap-1"><Info size={12} /> com movimentação: não pode ser excluído; valor e dados bancários travados</span>}
          </div>
          {excluir !== null && (
            <div className="rounded-lg bg-ink-800 border border-ink-700 p-4 space-y-3">
              <div className="text-sm text-rose-200 flex items-center gap-2"><AlertTriangle size={14} /> Excluir o cheque {seq} da tabela do Mega? Isso não tem desfazer.</div>
              <input className="input" placeholder="motivo (obrigatório)" value={excluir} onChange={e => setExcluir(e.target.value)} />
              <div className="flex gap-2 justify-end"><button className="btn-ghost text-xs" disabled={rodando} onClick={() => setExcluir(null)}>Cancelar</button><button className="btn-prim text-xs" disabled={rodando || !excluir.trim()} onClick={confirmarExclusao}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} Confirmar exclusão</button></div>
            </div>)}
          <div>
            <h3 className="text-sm font-semibold text-gray-200 flex items-center gap-2 mb-2"><History size={14} /> Ocorrências no Mega ({d.ocorrencias.length})</h3>
            {d.ocorrencias.length === 0 && <div className="text-xs text-gray-500">Nenhuma: cheque sem movimentação.</div>}
            <div className="space-y-1">{d.ocorrencias.map(o => (
              <div key={o.id} className={`text-xs rounded-lg px-3 py-2 ${/ESTORNO/.test(o.texto) ? 'bg-rose-900/20 text-rose-200' : 'bg-ink-800 text-gray-300'}`}>
                <span className="text-gray-500">{fmtHr(o.dt)}</span> · {o.texto} <span className="text-gray-500">· {fmt(o.valor)}{o.titulo ? ` · lançamento ${o.titulo}` : ''}{o.ref ? ` · baixa ${o.ref}` : ''}{o.ctrl ? ` · controle ${o.ctrl}` : ''}{o.dt_cheque ? ` · data do cheque ${fmtBr(o.dt_cheque)}` : ''}</span>
              </div>))}</div>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-gray-200 mb-2">Histórico do Gestor ({d.logs.length})</h3>
            {d.logs.length === 0 && <div className="text-xs text-gray-500">Nenhuma ação pelo Gestor ainda.</div>}
            <div className="space-y-1">{d.logs.map(l => (
              <div key={l.id} className="text-xs rounded-lg px-3 py-2 bg-ink-800 text-gray-300"><span className="text-gray-500">{fmtHr(l.dt)}</span> · <span className="text-gray-100">{l.acao}</span> {l.status === 'B' ? '' : l.status === 'S' ? '(simulação)' : l.status === 'E' ? '(estornado)' : '(recusado)'} · {l.login}{l.mensagem ? ` · ${l.mensagem}` : ''}{l.detalhe ? <div className="text-gray-500 mt-0.5 break-words">{l.detalhe}</div> : null}</div>))}</div>
          </div>
          {d.log_mega.length > 0 && <div>
            <h3 className="text-sm font-semibold text-gray-200 mb-2">Log de data do Mega ({d.log_mega.length})</h3>
            <div className="space-y-1">{d.log_mega.map((g, i) => <div key={i} className="text-xs text-gray-400">{fmtHr(g.dt)} · {g.op === 'I' ? 'inclusão' : g.op === 'U' ? 'alteração' : 'exclusão'} · data {fmtBr(g.de)} → {fmtBr(g.para)} · usu {g.usu || '?'}</div>)}</div>
          </div>}
        </>)}
        {editar && c && <Formulario travado={travado} filiais={filiais} onFechar={() => setEditar(false)} onGravado={() => { setEditar(false); carregar(); onMudou(); }}
          inicial={{ seq: c.seq, org: c.org, fil: c.fil, agn: c.agn, agn_nome: c.agn_nome, cmc7: c.cmc7 || '', codbarras: c.codbarras || '', banco: c.banco, agencia: c.agencia, conta: c.conta, numero: c.numero, dt_emissao: c.dt_emissao || '', dt_pre: c.dt_pre || '', valor: c.valor, emitente: c.emitente, cpfcnpj: c.cpfcnpj, tipo: c.tipo, obs: c.obs }} />}
      </div>
    </div>
  );
}

export default function Cheques() {
  const [filtros, setFiltros] = useState(null);
  const [f, setF] = useState({ fil: '', situacao: '', sit_cr: '', q: '', pre_de: '', pre_ate: '', com_saldo: '' });
  const [dados, setDados] = useState(null); const [erro, setErro] = useState('');
  const [novo, setNovo] = useState(false); const [aberto, setAberto] = useState(null);
  const ordRef = useRef(null);   // [11/12/2026] ordenacao da grade tambem no banco: com mais de 500 cheques, os 500 trazidos ja sao os da ordem clicada
  const carregar = () => { setDados(null); setErro(''); api.chqLista({ ...f, limite: 500, ordem: ordRef.current?.k, dir: ordRef.current?.dir }).then(setDados).catch(e => { setDados({ itens: [], total: 0 }); setErro(e.detalhe || e.message || 'Falha ao carregar.'); }); };
  useEffect(() => { api.chqFiltros().then(r => { setFiltros(r); if (r.filiais?.length && !f.fil) setF(x => ({ ...x, fil: String(r.filiais[0].fil) })); }).catch(e => setErro(e.detalhe || e.message)); }, []);
  useEffect(() => { if (filtros) carregar(); }, [filtros, f.fil, f.situacao, f.sit_cr, f.com_saldo, f.pre_de, f.pre_ate]);
  const itens = dados?.itens || [];
  // [07/12/2026] Quality: filtro em cada coluna da grade e, havendo cheque devolvido na lista, a coluna "Motivo da devolução".
  const temDev = itens.some(c => c.status === 'D' || c.dev_alinea);
  const motivo = c => (c.status === 'D' || c.dev_alinea ? (alineaTxt(c.dev_alinea) || 'não informado') : '');
  const FC = useFiltroColunas(itens, [
    { k: 'seq', txt: c => c.seq, ord: c => c.seq }, { k: 'fil', txt: c => c.fil, ord: c => c.fil }, { k: 'pre', txt: c => fmtBr(c.dt_pre), ord: c => c.dt_pre }, { k: 'num', txt: c => c.numero },
    { k: 'bco', txt: c => `${c.banco} / ${c.agencia} / ${c.conta}` }, { k: 'emi', txt: c => c.emitente }, { k: 'cli', txt: c => `${c.agn} ${c.agn_nome} ${c.agn_fantasia}`, ord: c => c.agn_nome },
    { k: 'val', txt: c => fmt(c.valor), ord: c => c.valor }, { k: 'rec', txt: c => fmt(c.saldo_rec), ord: c => c.saldo_rec }, { k: 'pag', txt: c => fmt(c.saldo_pag), ord: c => c.saldo_pag },
    { k: 'sit', txt: c => SIT[c.situacao]?.[0] || c.situacao }, { k: 'cr', txt: c => SITCR[c.sit_cr]?.[0] || '' },
    ...(temDev ? [{ k: 'mot', txt: motivo }] : []),
  ]);
  const vis = FC.filtradas;
  // so volta ao banco quando a lista veio cortada (total > trazidos); senao a ordenacao da tela ja basta
  useEffect(() => { const antes = ordRef.current; ordRef.current = FC.ordem; if (antes !== FC.ordem && dados && dados.total > itens.length) carregar(); }, [FC.ordem]);
  const tot = useMemo(() => vis.reduce((a, c) => ({ n: a.n + 1, valor: a.valor + c.valor, pag: a.pag + c.saldo_pag, rec: a.rec + c.saldo_rec }), { n: 0, valor: 0, pag: 0, rec: 0 }), [vis]);
  const filSel = filtros?.filiais?.find(x => String(x.fil) === String(f.fil));
  // [10/12/2026] Quality: exportar a tela em Excel. Busca TODOS os cheques dos filtros de cima (a grade so carrega os 500 mais recentes)
  // e aplica os filtros digitados nas colunas, as mesmas regras da grade. Valores como numero e datas como data no Excel.
  const [exportando, setExportando] = useState(false);
  const exportar = async () => {
    setExportando(true); setErro('');
    try {
      const r = await api.chqLista({ ...f, limite: 20000, exportar: '1', ordem: FC.ordem?.k, dir: FC.ordem?.dir });
      const rows = FC.filtrar(r.itens || []);
      // data = numero serial do Excel (o Date do JS fica com o fuso e o xlsx 0.18 gravava 06/11 como 05/11 23:59)
      const dt = s => { if (!s) return null; const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return y ? Date.UTC(y, m - 1, d) / 86400000 + 25569 : null; };
      const DATAS = ['Data Pré', 'Emissão', 'Cadastro', 'Devolvido em'];
      const linhas = rows.map(c => ({
        Seq: c.seq, Org: c.org, Filial: c.fil, 'Data Pré': dt(c.dt_pre), 'Emissão': dt(c.dt_emissao), Cadastro: dt(c.dt_cadastro),
        'Nº': c.numero, Banco: c.banco, 'Nome do banco': c.banco_nome, 'Agência': c.agencia, Conta: c.conta,
        Emitente: c.emitente, 'CPF/CNPJ emitente': c.cpfcnpj, 'Cód. cliente': c.agn, Cliente: c.agn_nome, Fantasia: c.agn_fantasia,
        Valor: c.valor, 'Saldo rec.': c.saldo_rec, 'Saldo pag.': c.saldo_pag,
        'Situação': SIT[c.situacao]?.[0] || c.situacao, CR: SITCR[c.sit_cr]?.[0] || c.sit_cr || '', 'Status Mega': c.status,
        'Ocorrência': c.status_txt, Lote: c.lote, 'Motivo da devolução': motivo(c), 'Devolvido em': dt(c.dev_dt), 'Observação': c.obs,
      }));
      const ws = XLSX.utils.json_to_sheet(linhas);
      const cab = Object.keys(linhas[0] || { Seq: 0 });
      const rng = XLSX.utils.decode_range(ws['!ref'] || 'A1:A1');
      for (let R = 1; R <= rng.e.r; R++) cab.forEach((h, C) => {
        const cel = ws[XLSX.utils.encode_cell({ r: R, c: C })]; if (!cel) return;
        if (cel.t === 'n' && DATAS.includes(h)) cel.z = 'dd/mm/yyyy';
        else if (cel.t === 'n' && ['Valor', 'Saldo rec.', 'Saldo pag.'].includes(h)) cel.z = '#,##0.00';
      });
      ws['!cols'] = cab.map(h => ({ wch: ['Emitente', 'Cliente', 'Fantasia', 'Ocorrência', 'Observação', 'Motivo da devolução', 'Nome do banco'].includes(h) ? 34 : Math.max(9, h.length + 2) }));
      ws['!autofilter'] = { ref: ws['!ref'] };
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Cheques');
      XLSX.writeFile(wb, `cheques-${new Date().toISOString().slice(0, 10)}${f.fil ? `-fil${f.fil}` : ''}.xlsx`);
    } catch (e) { setErro('Falha ao exportar: ' + (e.detalhe || e.message || e)); }
    finally { setExportando(false); }
  };
  return (
    <div className="p-6 space-y-5 max-w-[1500px] mx-auto">
      <div className="flex flex-wrap items-end gap-4">
        <div><h1 className="text-2xl font-semibold text-gray-100 tracking-tight">Cheques</h1><p className="text-sm text-gray-500">Cadastro de cheques recebidos, na mesma tabela da tela do Mega. Clique numa linha para ver o histórico, editar ou excluir.</p></div>
        <div className="ml-auto flex items-center gap-2"><button className="btn-ghost text-xs" onClick={carregar}><RefreshCw size={14} /> Atualizar</button><button className="btn-ghost text-xs" onClick={exportar} disabled={exportando || !dados} title="Exporta todos os cheques dos filtros (não só os 500 da tela), com os filtros das colunas">{exportando ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Exportar Excel</button><button className="btn-prim text-xs" onClick={() => setNovo(true)}><Plus size={14} /> Novo cheque</button></div>
      </div>
      <div className="card p-4 grid grid-cols-2 md:grid-cols-7 gap-3">
        <label className="text-xs text-gray-400 space-y-1"><span>Filial</span><select className="input" value={f.fil} onChange={e => setF({ ...f, fil: e.target.value })}><option value="">(todas)</option>{(filtros?.filiais || []).map(x => <option key={x.fil} value={x.fil}>{x.fil} · {x.nome} ({fmtN(x.n)})</option>)}</select></label>
        <label className="text-xs text-gray-400 space-y-1"><span>Situação</span><select className="input" value={f.situacao} onChange={e => setF({ ...f, situacao: e.target.value })}><option value="">(todas)</option><option value="A_COMPENSAR,DISPONIVEL,REPASSE_PARCIAL">Na carteira</option>{Object.entries(SIT).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select></label>
        <label className="text-xs text-gray-400 space-y-1"><span>Contas a receber</span><select className="input" value={f.sit_cr} onChange={e => setF({ ...f, sit_cr: e.target.value })}><option value="">(todos)</option>{Object.entries(SITCR).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select></label>
        <label className="text-xs text-gray-400 space-y-1"><span>Data Pré de</span><input className="input" type="date" value={f.pre_de} onChange={e => setF({ ...f, pre_de: e.target.value })} /></label>
        <label className="text-xs text-gray-400 space-y-1"><span>Data Pré até</span><input className="input" type="date" value={f.pre_ate} onChange={e => setF({ ...f, pre_ate: e.target.value })} /></label>
        <label className="text-xs text-gray-400 space-y-1"><span>Saldo</span><select className="input" value={f.com_saldo} onChange={e => setF({ ...f, com_saldo: e.target.value })}><option value="">(todos)</option><option value="1">só com saldo a pagar</option></select></label>
        <label className="text-xs text-gray-400 space-y-1"><span>Busca</span><div className="flex gap-1"><input className="input" placeholder="número, emitente, cliente (nome ou código), valor (10,00), seq" value={f.q} onChange={e => setF({ ...f, q: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') carregar(); }} /><button className="btn-ghost px-2" onClick={carregar}><Search size={14} /></button></div></label>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="kpi"><div className="kpi-label">cheques na lista</div><div className="kpi-value text-gray-100">{fmtN(tot.n)}{FC.ativos ? <span className="text-sm text-gray-500 font-normal"> de {fmtN(itens.length)} · <button className="text-prim-400 hover:underline" onClick={FC.limpar}>limpar filtros das colunas</button></span> : dados?.total > tot.n ? <span className="text-sm text-gray-500 font-normal"> de {fmtN(dados.total)}</span> : null}</div></div>
        <div className="kpi"><div className="kpi-label">valor</div><div className="kpi-value text-gray-100">{fmt(tot.valor)}</div></div>
        <div className="kpi"><div className="kpi-label">saldo a pagar (na carteira)</div><div className="kpi-value text-emerald-300">{fmt(tot.pag)}</div></div>
        <div className="kpi"><div className="kpi-label">saldo a receber (CR em aberto)</div><div className="kpi-value text-amber-300">{fmt(tot.rec)}</div></div>
      </div>
      {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3">{erro}</div>}
      {dados === null && <div className="text-sm text-gray-400 flex items-center gap-2 py-10 justify-center"><Loader2 size={16} className="animate-spin" /> carregando…</div>}
      {dados && itens.length === 0 && !erro && <div className="py-16 text-center text-2xl font-semibold text-gray-300">Nenhum cheque com esses filtros</div>}
      {itens.length > 0 && (
        <div className="card overflow-auto">
          <table className="w-full text-xs">
            <thead className="text-gray-500 uppercase tracking-wider text-[10px]"><tr>
              {[['Seq', 'seq'], ['Fil', 'fil'], ['Data Pré', 'pre'], ['Nº', 'num'], ['Banco / ag / conta', 'bco'], ['Emitente', 'emi'], ['Cliente', 'cli'], ['Valor', 'val'], ['Saldo rec.', 'rec'], ['Saldo pag.', 'pag'], ['Situação', 'sit'], ['CR', 'cr'], ...(temDev ? [['Motivo da devolução', 'mot']] : [])].map(([h, k]) => FC.cab(h, k, 'text-left px-3 py-2 whitespace-nowrap'))}</tr>
              {FC.linha('px-2 pb-2')}</thead>
            <tbody>{vis.length === 0 && <tr><td colSpan={13} className="px-3 py-6 text-center text-gray-500">Nenhum cheque com os filtros das colunas.</td></tr>}{vis.map(c => (
              <tr key={c.seq} className="border-t border-ink-700 hover:bg-ink-700/40 cursor-pointer" onClick={() => setAberto(c.seq)}>
                <td className="px-3 py-1.5 font-mono text-gray-400">{c.seq}</td><td className="px-3 py-1.5 text-gray-400">{c.fil}</td>
                <td className={`px-3 py-1.5 whitespace-nowrap ${c.dt_pre && c.dt_pre < hojeIso() && (c.situacao === 'A_COMPENSAR' || c.situacao === 'DISPONIVEL') ? 'text-amber-300' : 'text-gray-200'}`}>{fmtBr(c.dt_pre)}</td>
                <td className="px-3 py-1.5 font-mono text-gray-100">{c.numero}</td>
                <td className="px-3 py-1.5 font-mono text-gray-400 whitespace-nowrap">{c.banco} / {c.agencia} / {c.conta}</td>
                <td className="px-3 py-1.5 text-gray-200 max-w-[220px] truncate" title={c.emitente}>{c.emitente}</td>
                <td className="px-3 py-1.5 text-gray-400 max-w-[220px] truncate" title={`${c.agn} · ${c.agn_nome}`}>{c.agn_nome}</td>
                <td className="px-3 py-1.5 text-right text-gray-100 whitespace-nowrap">{fmt(c.valor)}</td>
                <td className={`px-3 py-1.5 text-right whitespace-nowrap ${c.saldo_rec > 0 ? 'text-amber-300' : 'text-gray-500'}`}>{fmt(c.saldo_rec)}</td>
                <td className={`px-3 py-1.5 text-right whitespace-nowrap ${c.saldo_pag > 0 ? 'text-emerald-300' : 'text-gray-500'}`}>{fmt(c.saldo_pag)}</td>
                <td className="px-3 py-1.5"><Badge sit={c.situacao} /></td>
                <td className={`px-3 py-1.5 whitespace-nowrap ${SITCR[c.sit_cr]?.[1]}`}>{SITCR[c.sit_cr]?.[0]}</td>
                {temDev && <td className="px-3 py-1.5 text-rose-200 max-w-[260px] truncate" title={motivo(c) + (c.dev_dt ? ` · devolvido em ${fmtBr(c.dev_dt)}` : '')}>{motivo(c)}{c.dev_dt ? <span className="text-gray-500"> · {fmtBr(c.dev_dt)}</span> : null}</td>}
              </tr>))}</tbody>
          </table>
        </div>)}
      {dados?.total > itens.length && <div className="text-xs text-gray-600">Mostrando os {fmtN(itens.length)} {FC.ordem ? 'primeiros na ordem escolhida' : 'mais recentes'} de {fmtN(dados.total)}. Use os filtros para refinar.</div>}
      {novo && <Formulario filiais={filtros?.filiais || []} inicial={vazio(filSel)} travado={false} onFechar={() => setNovo(false)} onGravado={r => { setNovo(false); carregar(); if (r.seq) setAberto(r.seq); }} />}
      {aberto && <Detalhe seq={aberto} filiais={filtros?.filiais || []} onFechar={() => setAberto(null)} onMudou={carregar} />}
    </div>
  );
}
