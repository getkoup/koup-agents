// Synthetic booking texts and the outputs of the pinned Koup Platform parsers. No real data.
//
// Provenance
//   Repo      /home/sachita/Desktop/koup/koup-platform, read only, revision 22600e6233ee17575c73b83b0a3eeebb3ee7cc4e
//   Executed  ghlBookingDescription       packages/agency/src/appointmentText.ts     blob b7249b0826ce4674bee81de89dd4616a452ffd5e
//             parseSalesCommissionV2Description, parseSalesCommissionV2Price
//                                         packages/agency/src/salesCommissionsV2.ts  blob d80076bc2b857b4eb48a90139333d4720dbd9e42
//             (pure dependency)           packages/agency/src/money.ts               blob eacb940d60a3ca623912e62136f178b8446ec09c
//   Read only workers/agencySync/src/analyticsMatchingSync.ts blob 54596d687b7292ca93c6e6e0b16cd5eb3f4b6b73
//             `stored` follows its lines 319 and 326-329: price cents are null when Price is duplicated,
//             otherwise parseSalesCommissionV2Price(fields.price).cents, whatever the parse status.
//             Service, car, deposit status and lead source are the parsed fields, unchanged.
//   Not run   matchSalesCommissionV2Category (analytics_category), calculateSalesCommissionV2Financials
//             (analytics_expected/actual/missed_cents), attribution, the worker, any build or script.
//
// Regenerate (offline, ephemeral directory, no install):
//   R=22600e6233ee17575c73b83b0a3eeebb3ee7cc4e; P=/home/sachita/Desktop/koup/koup-platform; D=$(mktemp -d)
//   for f in appointmentText salesCommissionsV2 money; do git -C $P show $R:packages/agency/src/$f.ts > $D/$f.ts; done
//   # save the script below as gen.ts outside $D, then:
//   env -i PATH=$PATH HOME=$D bun --no-install gen.ts $D   # paste the printed lines into PLATFORM_BOOKINGS
//
//   const dir = process.argv[2]!;
//   const { ghlBookingDescription } = await import(`${dir}/appointmentText.ts`);
//   const { parseSalesCommissionV2Description, parseSalesCommissionV2Price } = await import(`${dir}/salesCommissionsV2.ts`);
//   const t = (...lines: string[]) => lines.join('\n');
//   const inputs: [string, string | null, string | null][] = [ /* the name, description and notes below, in order */ ];
//   const cases = inputs.map(([name, description, notes]) => {
//     const used = ghlBookingDescription({ description, notes });
//     const parsed = parseSalesCommissionV2Description(used);
//     const price = parseSalesCommissionV2Price(parsed.fields.price);
//     return { name, description, notes, usedNotes: used !== null && used === notes && used !== description,
//       status: parsed.status, reviewReasons: parsed.reviewReasons, duplicateFields: parsed.duplicateFields,
//       category: parsed.fields.category, price: parsed.fields.price, priceStatus: price.status, priceCents: price.cents?.toString() ?? null,
//       stored: {
//         analytics_price_cents: parsed.duplicateFields.includes('price') ? null : price.cents?.toString() ?? null,
//         analytics_service: parsed.fields.service, analytics_car: parsed.fields.car,
//         analytics_deposit_status: parsed.fields.depositStatus, analytics_lead_source: parsed.fields.leadSource,
//         analytics_parse_status: parsed.status,
//       } };
//   });
//   console.log(cases.map((c) => '  ' + JSON.stringify(c) + ',').join('\n'));

export interface PlatformBooking {
  name: string; description: string | null; notes: string | null; usedNotes: boolean;
  status: string; reviewReasons: string[]; duplicateFields: string[];
  category: string | null; price: string | null; priceStatus: 'valid' | 'missing' | 'invalid'; priceCents: string | null;
  stored: { analytics_price_cents: string | null; analytics_service: string | null; analytics_car: string | null;
    analytics_deposit_status: string | null; analytics_lead_source: string | null; analytics_parse_status: string };
}

export const PLATFORM_BOOKINGS: PlatformBooking[] = [
  {"name":"structured","description":"Lead Source: DM\nCategory: Tint\nService: Ceramic tint\nPrice: $1,200\nCar: Sedan\nDeposit Status: Paid","notes":null,"usedNotes":false,"status":"structured","reviewReasons":[],"duplicateFields":[],"category":"Tint","price":"$1,200","priceStatus":"valid","priceCents":"120000","stored":{"analytics_price_cents":"120000","analytics_service":"Ceramic tint","analytics_car":"Sedan","analytics_deposit_status":"Paid","analytics_lead_source":"DM","analytics_parse_status":"structured"}},
  {"name":"notes fallback, sum price","description":null,"notes":"lead-source: DM Lead\nCategory: PPF\nService: Full front\nPrice: 800 + $150 total\nCar: Coupe\nDeposit Status: Deposit taken","usedNotes":true,"status":"structured","reviewReasons":[],"duplicateFields":[],"category":"PPF","price":"800 + $150 total","priceStatus":"valid","priceCents":"95000","stored":{"analytics_price_cents":"95000","analytics_service":"Full front","analytics_car":"Coupe","analytics_deposit_status":"Deposit taken","analytics_lead_source":"DM Lead","analytics_parse_status":"structured"}},
  {"name":"description wins over notes","description":"Customer called about tint","notes":"Lead Source: DM\nCategory: Tint\nService: Full tint\nPrice: $500","usedNotes":false,"status":"legacy_description","reviewReasons":["legacy_description"],"duplicateFields":[],"category":null,"price":null,"priceStatus":"missing","priceCents":null,"stored":{"analytics_price_cents":null,"analytics_service":null,"analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":null,"analytics_parse_status":"legacy_description"}},
  {"name":"zero price","description":"Lead Source: Direct Message\nCategory: Coating\nService: Ceramic coating\nPrice: $0\nDeposit Status: None","notes":null,"usedNotes":false,"status":"structured","reviewReasons":[],"duplicateFields":[],"category":"Coating","price":"$0","priceStatus":"valid","priceCents":"0","stored":{"analytics_price_cents":"0","analytics_service":"Ceramic coating","analytics_car":null,"analytics_deposit_status":"None","analytics_lead_source":"Direct Message","analytics_parse_status":"structured"}},
  {"name":"missing price","description":"Lead Source: Google\nCategory: Tint\nService: Windshield\nPrice:","notes":null,"usedNotes":false,"status":"invalid_structure","reviewReasons":["missing_price"],"duplicateFields":[],"category":"Tint","price":null,"priceStatus":"missing","priceCents":null,"stored":{"analytics_price_cents":null,"analytics_service":"Windshield","analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":"Google","analytics_parse_status":"invalid_structure"}},
  {"name":"invalid price","description":"Lead Source: dm\nCategory: Tint\nService: Rear window\nPrice: TBD","notes":null,"usedNotes":false,"status":"invalid_structure","reviewReasons":["invalid_price"],"duplicateFields":[],"category":"Tint","price":"TBD","priceStatus":"invalid","priceCents":null,"stored":{"analytics_price_cents":null,"analytics_service":"Rear window","analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":"dm","analytics_parse_status":"invalid_structure"}},
  {"name":"duplicate price","description":"Lead Source: Instagram\nCategory: Tint\nService: Full tint\nPrice: $300\nPrice: $400","notes":null,"usedNotes":false,"status":"invalid_structure","reviewReasons":["duplicate_field"],"duplicateFields":["price"],"category":"Tint","price":"$300","priceStatus":"valid","priceCents":"30000","stored":{"analytics_price_cents":null,"analytics_service":"Full tint","analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":"Instagram","analytics_parse_status":"invalid_structure"}},
  {"name":"priced, missing category","description":"Lead Source: DM\nService: Detail\nPrice: $250","notes":null,"usedNotes":false,"status":"invalid_structure","reviewReasons":["missing_category"],"duplicateFields":[],"category":null,"price":"$250","priceStatus":"valid","priceCents":"25000","stored":{"analytics_price_cents":"25000","analytics_service":"Detail","analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":"DM","analytics_parse_status":"invalid_structure"}},
  {"name":"legacy","description":"Full tint quoted at 400","notes":null,"usedNotes":false,"status":"legacy_description","reviewReasons":["legacy_description"],"duplicateFields":[],"category":null,"price":null,"priceStatus":"missing","priceCents":null,"stored":{"analytics_price_cents":null,"analytics_service":null,"analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":null,"analytics_parse_status":"legacy_description"}},
  {"name":"missing description","description":null,"notes":"   ","usedNotes":false,"status":"missing_description","reviewReasons":["missing_description"],"duplicateFields":[],"category":null,"price":null,"priceStatus":"missing","priceCents":null,"stored":{"analytics_price_cents":null,"analytics_service":null,"analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":null,"analytics_parse_status":"missing_description"}},
  {"name":"non-DM label containing DM","description":"Lead Source: Instagram DM\nCategory: Tint\nService: Full tint\nPrice: 500","notes":null,"usedNotes":false,"status":"structured","reviewReasons":[],"duplicateFields":[],"category":"Tint","price":"500","priceStatus":"valid","priceCents":"50000","stored":{"analytics_price_cents":"50000","analytics_service":"Full tint","analytics_car":null,"analytics_deposit_status":null,"analytics_lead_source":"Instagram DM","analytics_parse_status":"structured"}},
];
