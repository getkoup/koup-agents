import { z } from 'zod/v4';
import { callFn, type Tx } from './db';
import { ToolError } from './errors';
import { squareMoney } from './money';

const currencies = new Set(Intl.supportedValuesOf('currency'));
const gaps = {
  disabled: 'Square is switched off in Agents.',
  disabled_connections: 'No assigned Square connection is enabled in Agents.',
  unassigned: 'No production Square location is assigned to this client.',
  source_access_required: 'The read-only source role lacks access to the Square ledger.',
  source_schema_unavailable: 'The Square source tables or columns are unavailable.',
  invalid_location_timezone: 'A Square location timezone could not be resolved.',
  partial: 'Partial Square coverage. These are observed amounts only. Check disabled connections, backfill, reconnect and sync coverage.',
};
const result = z.object({
  status: z.enum(['covered','assigned',...Object.keys(gaps)]),
  coverage: z.object({
    locations:z.number(), inactive:z.number(), reconnect:z.number(), backfilling:z.number(), unsynced:z.number(),
    oldestSync:z.string().nullable(), newestSync:z.string().nullable(), disabledConnections:z.boolean(),
    beforeBackfill:z.number(), behind:z.number(),
  }).optional(),
  rows: z.array(z.object({
    currency:z.string().regex(/^[A-Z]{3}$/), payments:z.number(), refunds:z.number(),
    gross:z.string().regex(/^-?\d+$/), refunded:z.string().regex(/^-?\d+$/),
  })).max(20).optional(),
});

function money(minor: bigint, digits: number) {
  const value = (minor < 0n ? -minor : minor).toString().padStart(digits + 1,'0');
  return (minor < 0n ? '-' : '') + (digits ? value.slice(0,-digits) + '.' + value.slice(-digits) : value);
}

export async function squarePayments(tx: Tx, client_id: string, period?: {from:string; to:string}) {
  const data = result.parse(await callFn(tx,'square_payments',{client_id,...period}));
  const warning = gaps[data.status as keyof typeof gaps];
  const source = { status:data.status, coverage:data.coverage, ...(warning ? {warning} : {}) };
  if (!period) return source;
  const rows = data.rows?.map(({currency,payments,refunds,gross,refunded}) => {
    if (!currencies.has(currency)) throw new ToolError('INVALID','Unrecognized Square currency.');
    const digits = new Intl.NumberFormat('en-US',{style:'currency',currency}).resolvedOptions().maximumFractionDigits!;
    return { currency, payments, refunds, gross:money(BigInt(gross),digits), refunded:money(BigInt(refunded),digits),
      netCollected:money(BigInt(gross)-BigInt(refunded),digits) };
  });
  return {
    ...period, ...source, rows: rows ?? null,
    basis: 'Production Square only. COMPLETED payments including tips and tax less COMPLETED refunds, each on its own location-local creation day. Fees are not deducted. Separate currencies. No ad, campaign or booking link. Empty rows mean no completed events observed. Never assume zero with incomplete coverage.',
    definitions: squareMoney,
  };
}
