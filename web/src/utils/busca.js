// [11/12/2026 macmini] Busca unica do Gestor (devolutiva da Quality: "Filtrar nao pesquisa - verifique todas").
// Regra: o usuario digita como VE na tela. Cada valor entra no indice em varias formas:
//   - texto sem acento e sem diferenca de maiuscula;
//   - data ISO (2026-11-26) tambem como 26/11/2026 e 26/11;
//   - numero como 1234.56, 1.234,56, 1234,56, R$ 1.234,56 e inteiro sem casas (1234 / 1.234).
// Varias palavras = todas precisam aparecer (em qualquer coluna). Objetos/arrays aninhados entram tambem.
const semAcento = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const ISO = /^(\d{4})-(\d{2})-(\d{2})/;

function formas(v, out, prof = 0) {
  if (v == null || prof > 3) return;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return;
    out.push(String(v));
    const d2 = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    out.push(v.toLocaleString('pt-BR', d2), v.toLocaleString('pt-BR', { ...d2, useGrouping: false }));
    if (Number.isInteger(v)) out.push(v.toLocaleString('pt-BR'));
    else out.push(v.toLocaleString('pt-BR', { maximumFractionDigits: 4 }));
    return;
  }
  if (typeof v === 'boolean') return;
  if (Array.isArray(v)) { v.forEach(x => formas(x, out, prof + 1)); return; }
  if (v instanceof Date) { formas(v.toISOString().slice(0, 10), out, prof); return; }
  if (typeof v === 'object') { Object.values(v).forEach(x => formas(x, out, prof + 1)); return; }
  const t = String(v); out.push(t);
  const m = ISO.exec(t);
  if (m) out.push(`${m[3]}/${m[2]}/${m[1]}`, `${m[3]}/${m[2]}/${m[1].slice(2)}`, `${m[2]}/${m[1]}`);
}

// indice de busca de uma linha (ou de uma lista de campos escolhidos)
export function textoBusca(obj) { const out = []; formas(obj, out); return semAcento(out.join(' | ')); }

// termos digitados -> lista de palavras normalizadas ("R$" e espacos extras ignorados)
export function termosBusca(busca) {
  return semAcento(busca).replace(/r\$\s*/g, '').split(/\s+/).filter(Boolean);
}

// true se a linha casa com TODOS os termos. Use com useMemo; para listas grandes passe o indice ja calculado.
export function casaBusca(objOuIndice, busca) {
  const termos = Array.isArray(busca) ? busca : termosBusca(busca);
  if (!termos.length) return true;
  const idx = typeof objOuIndice === 'string' ? objOuIndice : textoBusca(objOuIndice);
  return termos.every(t => idx.includes(t));
}

// filtra uma lista inteira (campos opcional: so essas chaves entram)
export function filtraBusca(lista, busca, campos) {
  const termos = termosBusca(busca);
  if (!termos.length) return lista;
  return lista.filter(l => casaBusca(campos ? textoBusca(campos.map(c => (typeof c === 'function' ? c(l) : l[c]))) : textoBusca(l), termos));
}
