// [03/12/2026 - Alexandre Carvalho] Filtro das listas de cheques (repasse, deposito). Pedido da Quality: o cheque tem que ser achado tambem pelo
// AGENTE do Mega (cliente da Quality), nao so pelo nome escrito no cheque (que pode ser o cliente do cliente).
// Casa: numero, seq, emitente, CPF/CNPJ do emitente, agente (codigo, nome, fantasia, CNPJ) e valor ("10,00" / "1.234,56").
import { casaBusca } from '../../utils/busca';
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
export function casaCheque(c, busca) {
  const q = norm(busca).replace(/R\$\s*/g, '').trim();   // [11/12/2026] "R$ 1.234,56" tambem
  if (!q) return true;
  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$|^\d+,\d{1,2}$/.test(q)) {               // valor
    const v = Number(q.replace(/\./g, '').replace(',', '.'));
    return Math.abs(Number(c.valor || 0) - v) < 0.005 || Math.abs(Number(c.saldo_pag || 0) - v) < 0.005 || Math.abs(Number(c.saldo_rec || 0) - v) < 0.005;
  }
  const dig = q.replace(/\D/g, '');
  if (/^\d+$/.test(q) && (String(c.agn) === q || String(c.seq) === q)) return true;   // codigo do agente / seq exatos
  if (norm(`${c.numero} ${c.emitente} ${c.agn} ${c.agn_nome} ${c.agn_fantasia} ${c.seq}`).includes(q)) return true;
  if (dig.length >= 5 && `${c.agn_cgc} ${c.cpfcnpj}`.replace(/\D/g, ' ').split(' ').some(x => x.includes(dig))) return true;
  // [11/12/2026] devolutiva da Quality ("Filtrar - verifique todas"): qualquer coluna como aparece na tela
  // (data dd/mm/aaaa, banco, situacao...) e varias palavras ao mesmo tempo
  return casaBusca(c, busca);
}
