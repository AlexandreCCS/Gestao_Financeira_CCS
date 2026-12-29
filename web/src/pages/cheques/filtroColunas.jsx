// [07/12/2026 - Alexandre Carvalho] Filtro por coluna nas grades de cheque (pedido da Quality: "todas as telas do cheque com filtro
// nesses campos"). Uma linha de campos logo abaixo do cabecalho; cada campo filtra a sua coluna na lista ja carregada (sem ir ao banco).
// Casa sem acento e sem caixa; se o filtro tem so digitos, casa tambem contra os digitos do texto (ex.: "1000" acha "R$ 1.000,00").
import React, { useMemo, useState } from 'react';

export const ALINEAS = [
  ['11', 'Sem fundos · 1ª apresentação'], ['12', 'Sem fundos · 2ª apresentação (não reapresenta)'], ['13', 'Conta encerrada'], ['14', 'Prática espúria'],
  ['20', 'Folha cancelada por solicitação do correntista'], ['21', 'Contraordem (sustação) do emitente'], ['22', 'Divergência ou insuficiência de assinatura'],
  ['24', 'Bloqueio judicial / determinação do Banco Central'], ['25', 'Cancelamento de talonário pelo banco'], ['28', 'Contraordem por furto ou roubo'],
  ['30', 'Furto ou roubo de cheque'], ['31', 'Erro formal de preenchimento'], ['33', 'Divergência de endosso'], ['35', 'Cheque fraudado'],
  ['37', 'Registro inconsistente'], ['43', 'Sem CPF/CNPJ válido'], ['44', 'Cheque prescrito'], ['48', 'Valor acima de R$ 100 sem beneficiário'], ['49', 'Remessa nula'], ['??', 'Outro motivo'],
];
export const alineaTxt = a => { if (!a) return ''; const x = ALINEAS.find(([k]) => k === String(a).trim()); return x ? `${x[0]} · ${x[1]}` : `alínea ${a}`; };

const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const casa = (texto, filtro) => {
  const q = norm(filtro).trim(); if (!q) return true;
  const t = norm(texto);
  if (t.includes(q)) return true;
  return /^\d+$/.test(q) && t.replace(/\D/g, '').includes(q);
};

// [11/12/2026] Ordenar clicando no titulo da coluna (pedido da Quality: "clicar em Valor ordena do menor para o maior, Cliente em ordem
// alfabetica"). 1o clique = crescente, 2o = decrescente, 3o = volta a ordem original. Numero e data comparam como numero/data, texto sem
// acento e sem caixa. ord: c => valor usado na ordenacao (sem ord, usa o txt da coluna).
const cmpTxt = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
const vazio = v => v == null || v === '';
const cmp = (a, b) => (vazio(a) ? (vazio(b) ? 0 : 1) : vazio(b) ? -1 : (typeof a === 'number' && typeof b === 'number') ? a - b : cmpTxt.compare(String(a), String(b)));

// cols: [{ k: 'numero', txt: c => c.numero, ord?: c => c.valor, ph?: 'texto do campo vazio' }] na ordem das colunas; null = coluna sem filtro (ex.: checkbox).
export function useFiltroColunas(linhas, cols) {
  const [f, setF] = useState({});
  const [ordem, setOrdem] = useState(null);   // { k, dir: 'asc' | 'desc' }
  const ativos = cols.filter(c => c && (f[c.k] || '').trim());
  const colOrd = ordem && cols.find(c => c && c.k === ordem.k);
  const ordenar = rows => {
    if (!colOrd) return rows;
    const fn = colOrd.ord || colOrd.txt, s = ordem.dir === 'desc' ? -1 : 1;
    // vazios sempre no fim; empate mantem a ordem original (Array.sort e estavel)
    return rows.map(l => [fn(l), l]).sort(([a], [b]) => (vazio(a) || vazio(b) ? cmp(a, b) : s * cmp(a, b))).map(x => x[1]);
  };
  // [10/12/2026] filtrar(): os mesmos filtros das colunas aplicados a outra lista (exportacao de todos os cheques, nao so os da grade)
  const filtrar = rows => ordenar(ativos.length ? (rows || []).filter(l => ativos.every(c => casa(c.txt(l), f[c.k]))) : (rows || []));
  const filtradas = useMemo(() => filtrar(linhas), [linhas, f, ordem]);
  const clicar = k => setOrdem(o => (!o || o.k !== k ? { k, dir: 'asc' } : o.dir === 'asc' ? { k, dir: 'desc' } : null));
  // titulo clicavel da coluna: cab('Valor', 'val', 'text-right px-3 py-2')
  // [29/12/2026] 4o argumento opcional: dica (title) explicando a coluna, usada no BI de faturamento
  const cab = (rotulo, k, cls = '', dica) => {
    const at = ordem?.k === k;
    return (<th key={k || rotulo} className={`${cls} ${k ? 'cursor-pointer select-none hover:text-gray-300' : ''} ${at ? 'text-prim-400' : ''}`} onClick={k ? () => clicar(k) : undefined}
      title={dica || (k ? (at ? (ordem.dir === 'asc' ? 'Crescente. Clique para decrescente' : 'Decrescente. Clique para voltar à ordem original') : 'Clique para ordenar') : undefined)}>
      {rotulo}{k ? <span className={`ml-1 ${at ? '' : 'opacity-30'}`}>{at ? (ordem.dir === 'asc' ? '▲' : '▼') : '↕'}</span> : null}</th>);
  };
  const limpar = () => setF({});
  const linha = (cls = 'px-1 py-1') => (
    <tr className="normal-case tracking-normal">
      {cols.map((c, i) => <th key={c ? c.k : `x${i}`} className={cls}>{c
        ? <input className="w-full min-w-[3rem] bg-ink-900 border border-ink-700 rounded px-1.5 py-0.5 text-[11px] font-normal text-gray-200 outline-none focus:border-prim-500" placeholder={c.ph || 'filtrar'} value={f[c.k] || ''} onChange={e => setF(x => ({ ...x, [c.k]: e.target.value }))} onClick={e => e.stopPropagation()} />
        : (ativos.length ? <button type="button" className="text-[10px] text-prim-400 hover:underline" onClick={limpar} title="Limpar os filtros das colunas">limpar</button> : null)}</th>)}
    </tr>);
  return { filtradas, filtrar, linha, ativos: ativos.length, limpar, ordem, cab };
}
