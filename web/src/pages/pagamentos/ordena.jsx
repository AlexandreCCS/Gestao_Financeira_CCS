// [11/12/2026 macmini] Ordenar clicando no titulo da coluna (devolutiva da Quality: "ordenar - todos"). Mesmo comportamento da tela
// de Cheques: 1o clique crescente, 2o decrescente, 3o volta a ordem original. Numero/data pelo valor, texto sem acento e sem caixa,
// vazios sempre no fim.
import React, { useMemo, useState } from 'react';

const col = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
const vazio = v => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));
const cmp = (a, b) => (typeof a === 'number' && typeof b === 'number') ? a - b : col.compare(String(a), String(b));

// chaves: { k: linha => valor }. Sem a chave, usa linha[k].
export function useOrdena(linhas, chaves = {}) {
  const [ordem, setOrdem] = useState(null);   // { k, dir }
  const ordenadas = useMemo(() => {
    if (!ordem || !linhas) return linhas || [];
    const fn = chaves[ordem.k] || (l => l[ordem.k]); const s = ordem.dir === 'desc' ? -1 : 1;
    return linhas.map(l => [fn(l), l]).sort(([a], [b]) => vazio(a) ? (vazio(b) ? 0 : 1) : vazio(b) ? -1 : s * cmp(a, b)).map(x => x[1]);
  }, [linhas, ordem]);   // eslint-disable-line react-hooks/exhaustive-deps
  const clicar = k => setOrdem(o => (!o || o.k !== k ? { k, dir: 'asc' } : o.dir === 'asc' ? { k, dir: 'desc' } : null));
  // <Th>: cabecalho clicavel. th(rotulo, k, className, title)
  const th = (rotulo, k, cls = '', title) => {
    const at = ordem?.k === k;
    return (
      <th key={k} className={`${cls} cursor-pointer select-none hover:text-gray-200 ${at ? 'text-prim-400' : ''}`} onClick={() => clicar(k)}
          title={title || (at ? (ordem.dir === 'asc' ? 'Crescente. Clique para decrescente' : 'Decrescente. Clique para voltar à ordem original') : 'Clique para ordenar')}>
        {rotulo}<span className={`ml-1 ${at ? '' : 'opacity-30'}`}>{at ? (ordem.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
      </th>);
  };
  return { ordenadas, th, ordem, setOrdem };
}
