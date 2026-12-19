/** Comma-separated terms match any substring, ignoring case and empty terms. */
export function keyFilter(input: string) {
  const terms = input
    .toLowerCase()
    .split(",")
    .map((term) => term.trim())
    .filter(Boolean);
  return (key: string) => {
    const name = key.toLowerCase();
    return !terms.length || terms.some((term) => name.includes(term));
  };
}
