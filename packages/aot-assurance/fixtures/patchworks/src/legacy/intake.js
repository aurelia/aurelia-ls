const storageKey = 'cafe-tickets';

export async function readTickets() {
  const response = await fetch('/intake.json');
  if (!response.ok) throw Error(response.statusText);
  const old = JSON.parse(localStorage.getItem(storageKey) || '{}');
  return (await response.json()).items.map(ticket => ({
    ...ticket,
    customer: ticket.customer ?? { display: ticket.contact_name },
    ...old[ticket.code],
  }));
}

export function saveTicket(row) {
  const pending = JSON.parse(localStorage.getItem(storageKey) || '{}');
  pending[row.code] = { notes: row.notes, claimed: true };
  localStorage.setItem(storageKey, JSON.stringify(pending));
}
