export function validate(record) {
  const errors = [];
  const name = (record.name ?? '').trim();
  const email = (record.email ?? '').trim().toLowerCase();
  const raw = (record.phone ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  const phone = raw === '' ? '' : (raw.startsWith('+') ? '+' : '') + digits;
  if (!name) errors.push('name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@.]+$/.test(email)) errors.push('email');
  if (raw !== '' && (digits.length < 7 || digits.length > 15)) errors.push('phone');
  return { value: { name, email, phone }, errors };
}
