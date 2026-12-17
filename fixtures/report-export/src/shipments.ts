export const shipments = [
  { date: '2026-03-04', id: 'DS-103', city: 'Leiden' },
  { date: '2026-03-05', id: 'DS-104', city: 'Rotterdam' },
  { date: '2026-03-06', id: 'DS-105', city: 'Utrecht' },
];

export function downloadCsv(name: string, columns: string[], rows: string[][]) {
  const csv = [columns, ...rows].map(row => row.join(',')).join('\r\n') + '\r\n';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
