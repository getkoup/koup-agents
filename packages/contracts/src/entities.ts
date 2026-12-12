export type EntityKind = 'lead' | 'contact' | 'campaign' | 'ad_set' | 'ad';

export interface EntityRecord {
  id: string;
  kind: EntityKind;
  /** Platform identifier for ad entities, separate from the scoped record UUID. */
  externalId?: string | null;
  title: string;
  subtitle: string;
  sections: { title: string; fields: { label: string; value: string | null }[] }[];
}
