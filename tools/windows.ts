// The dev window and its 6-hour slices, for research tools. A slice keeps only the coins created
// inside it, as the house collector does for a live window (a coin enters the universe on its
// CreateEvent), and ends at its own last slot, where the replay flattens what is left.
// Offset slices (half a slice later) give four more 6-hour windows that cut the day elsewhere.

export interface Window {
  name: string;
  ds: any;
}

function slice(ds: any, name: string, lo: number, hi: number): Window {
  const born = new Set<string>();
  const batches: any[] = [];
  for (const b of ds.batches) {
    if (b.slot < lo || b.slot >= hi) continue;
    const events = b.events.filter((e: any) => {
      if (e.event === 'CreateEvent') born.add(e.mint);
      return born.has(e.mint);
    });
    if (events.length > 0) batches.push({ slot: b.slot, events });
  }
  return { name, ds: { ...ds, batches, events: batches.flatMap((b) => b.events), endSlot: hi - 1 } };
}

export function windows(ds: any, offsets = false): Window[] {
  const first = ds.batches[0].slot as number;
  const span = Math.ceil((ds.endSlot - first + 1) / 4);
  const out: Window[] = [{ name: 'full24h', ds }];
  for (let i = 0; i < 4; i++) out.push(slice(ds, `slice${i + 1}`, first + i * span, Math.min(first + (i + 1) * span, ds.endSlot + 1)));
  if (offsets) for (let i = 0; i < 3; i++) out.push(slice(ds, `shift${i + 1}`, first + i * span + span / 2, first + (i + 1) * span + span / 2));
  return out;
}
