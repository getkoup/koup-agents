import { deepStrictEqual, doesNotMatch, match, ok, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BusinessRule, Client } from '@koup-agents/contracts';
import {
  arrangeRules, calculationKey, calculationNameOf, emptyRuleForm, formFromRule, formKey, RuleEditorForm, ruleKeyFrom, ruleProblem, ruleRequest, RuleRow,
  RulesPanel, ruleText, whenClause, type ListedRule, type RulesApi,
} from './RulesEditor';

/* All values are synthetic. */
const unused = new Proxy({}, { get: () => () => { throw new Error('rendering must not call the api'); } }) as RulesApi;
const MANGO = '00000000-0000-4000-8000-0000000000c1';
const clients: Client[] = [{ id: MANGO, ordinal: 1, name: 'Mango', currency: 'USD', serviceAreaCities: [] }];
const agents = [{ id: 'mother', name: 'Mira' }, { id: 'account_analyst', name: 'Account Analyst' }];
const rule = (over: Partial<ListedRule>): ListedRule => ({
  ruleKey: 'answer.collections_first', clientId: null, version: 2, kind: 'answer', title: 'Collections first', appliesWhen: 'a report shows booking value',
  instruction: 'Show Square collections first.', params: null, agents: ['mother', 'account_analyst'], status: 'active', restoredVersion: null,
  sourceProposalId: null, migratedFrom: null, authorId: null, createdAt: '2026-12-01T10:00:00Z', effective: true, ...over,
});
const CALC = rule({ ruleKey: 'calc.our_cost_per_booking', kind: 'calculation', title: 'our cost per booking', instruction: null,
  params: { metric: 'cost_per_booking', statuses: ['confirmed', 'showed'] }, appliesWhen: 'someone asks for our cost per booking' });

test('keys come from the title, and calculation keys from the checked calculation name', () => {
  strictEqual(ruleKeyFrom('answer', 'Show collections first!'), 'answer.show_collections_first');
  strictEqual(ruleKeyFrom('workflow', '   '), '');
  strictEqual(calculationKey('Our cost per booking'), 'calc.our_cost_per_booking');
  strictEqual(calculationKey('official cost'), null, 'reserved words are refused like the 0018 name check');
  strictEqual(calculationNameOf('calc.our_cost_per_booking'), 'our cost per booking');
  strictEqual(formKey({ ...emptyRuleForm('answer'), title: 'Show collections first', key: '' }, null), 'answer.show_collections_first');
  strictEqual(formKey({ ...emptyRuleForm('answer'), title: 'x', key: 'Bad Key' }, null), null);
  strictEqual(formKey({ ...emptyRuleForm('answer'), title: 'x' }, 'answer.fixed'), 'answer.fixed', 'an existing key never changes');
  for (const key of ['answer.show_collections_first', 'calc.our_cost_per_booking']) ok(/^[a-z][a-z0-9_.-]{2,80}$/.test(key), key);
});

test('answer and workflow rules need a title, when, instruction and an agent', () => {
  const f = { ...emptyRuleForm('answer'), title: 'Collections first', appliesWhen: 'a report shows booking value', instruction: 'Show collections first.' };
  strictEqual(ruleProblem(f, null), null);
  strictEqual(ruleProblem({ ...f, title: 'x' }, null), 'Add a short title.');
  strictEqual(ruleProblem({ ...f, instruction: '' }, null), 'Write what agents should do.');
  strictEqual(ruleProblem({ ...f, kind: 'workflow', instruction: '' }, null), 'Write the steps.');
  strictEqual(ruleProblem({ ...f, appliesWhen: '' }, null), 'Say when this applies.');
  strictEqual(ruleProblem({ ...f, agents: [] }, null), 'Choose at least one agent.');
  strictEqual(ruleProblem({ ...f, instruction: 'x'.repeat(1201) }, null), 'The instruction is too long.');
  deepStrictEqual(ruleRequest(f, MANGO, null, null), {
    rule_key: 'answer.collections_first', client_id: MANGO, kind: 'answer', applies_when: 'a report shows booking value',
    agents: ['mother', 'account_analyst'], title: 'Collections first', instruction: 'Show collections first.',
  });
  deepStrictEqual(ruleRequest({ ...f }, null, 'answer.collections_first', 4)?.base_version, 4);
  strictEqual(ruleRequest({ ...f, title: 'x' }, null, null, null), null);
});

test('a calculation rule saves checked params under its calc key and never sends an instruction', () => {
  const form = formFromRule(CALC);
  strictEqual(form.title, 'our cost per booking');
  deepStrictEqual(form.fields.statuses, ['confirmed', 'showed']);
  const req = ruleRequest({ ...form }, null, null, null);
  deepStrictEqual(req, {
    rule_key: 'calc.our_cost_per_booking', client_id: null, kind: 'calculation', applies_when: 'someone asks for our cost per booking',
    agents: ['mother', 'account_analyst'], title: 'our cost per booking', params: { metric: 'cost_per_booking', statuses: ['confirmed', 'showed'] },
  });
  strictEqual(ruleProblem({ ...form, fields: { ...form.fields, statuses: [] } }, null) !== null, true, 'an incomplete measure cannot be saved');
  strictEqual(ruleProblem({ ...form, title: 'verified cost' }, null)?.startsWith('Use 2 to 6 plain words'), true);
  match(ruleText(CALC), /Measure: /);
  match(ruleText(rule({})), /Instruction:\nShow Square collections first\./);
});

test('a client sees its own overrides, inherited agency rules and what it switched off', () => {
  const list: ListedRule[] = [
    rule({}),
    rule({ ruleKey: 'answer.tables', title: 'Tables' }),
    rule({ clientId: MANGO, version: 1, instruction: 'Mango: collections last.' }),
    rule({ ruleKey: 'workflow.weekly', kind: 'workflow', clientId: MANGO, status: 'retired' }),
    CALC,
  ];
  const a = arrangeRules(list, MANGO, 'all');
  deepStrictEqual(a.own.map(r => r.ruleKey), ['answer.collections_first']);
  deepStrictEqual(a.inherited.map(r => r.ruleKey), ['answer.collections_first', 'answer.tables', 'calc.our_cost_per_booking']);
  deepStrictEqual(a.retired.map(r => r.ruleKey), ['workflow.weekly']);
  strictEqual(a.overridden('answer.collections_first'), true);
  strictEqual(a.overridden('answer.tables'), false);
  deepStrictEqual(arrangeRules(list, null, 'calculation').own.map(r => r.ruleKey), ['calc.our_cost_per_booking']);
  deepStrictEqual(arrangeRules(list, null, 'all').inherited, []);
});

test('"Use the agency default again": an inherited client head is hidden, stops overriding and is the base of the next override', () => {
  const list: ListedRule[] = [
    rule({}),
    rule({ clientId: MANGO, version: 3, status: 'inherited', effective: false }),
    rule({ ruleKey: 'answer.client_only', title: 'Client only', clientId: MANGO, version: 1 }),
    rule({ ruleKey: 'answer.tables', title: 'Tables' }),
    rule({ ruleKey: 'answer.tables', title: 'Tables', clientId: MANGO, version: 2, status: 'retired' }),
  ];
  const a = arrangeRules(list, MANGO, 'all');
  deepStrictEqual(a.own.map(r => r.ruleKey), ['answer.client_only']);
  deepStrictEqual(a.retired.map(r => r.ruleKey), ['answer.tables']);
  strictEqual(a.overridden('answer.collections_first'), false);
  strictEqual(a.overridden('answer.tables'), true);
  strictEqual(a.parkedVersion('answer.collections_first'), 3);
  strictEqual(a.parkedVersion('answer.tables'), null);
  strictEqual(a.hasAgencyDefault('answer.tables'), true);
  strictEqual(a.hasAgencyDefault('answer.client_only'), false);
  // A new override on top of the inherited head sends its version, so the save is not stale.
  deepStrictEqual(ruleRequest(formFromRule(rule({})), MANGO, 'answer.collections_first', a.parkedVersion('answer.collections_first'))?.base_version, 3);

  const button = /Use the agency default again/;
  const own = (over: Partial<ListedRule>, props: { agencyDefault?: boolean; editable?: boolean }) => renderToStaticMarkup(
    <RuleRow rule={rule({ clientId: MANGO, ...over })} scope={MANGO} client={unused} clients={clients} agents={agents}
      editable={props.editable ?? true} agencyDefault={props.agencyDefault} onChanged={() => {}} />);
  const both = own({}, { agencyDefault: true });
  match(both, button); match(both, /Turn off here/);
  match(own({ status: 'retired' }, { agencyDefault: true }), button);
  doesNotMatch(own({}, { agencyDefault: false }), button);
  doesNotMatch(own({}, { agencyDefault: true, editable: false }), button);
  doesNotMatch(renderToStaticMarkup(<RuleRow rule={rule({})} scope={MANGO} client={unused} clients={clients} agents={agents} inherited editable
    agencyDefault onChanged={() => {}} />), button);
  doesNotMatch(renderToStaticMarkup(<RuleRow rule={rule({})} scope={null} client={unused} clients={clients} agents={agents} editable
    agencyDefault onChanged={() => {}} />), button);
});

test('rows show kind, override state and only the actions the person may take', () => {
  const agencyForAdmin = renderToStaticMarkup(<RuleRow rule={rule({})} scope={MANGO} client={unused} clients={clients} agents={agents} inherited editable onChanged={() => {}} />);
  match(agencyForAdmin, /Override for this client/); doesNotMatch(agencyForAdmin, />Retire</); doesNotMatch(agencyForAdmin, />History</);
  const overridden = renderToStaticMarkup(<RuleRow rule={rule({})} scope={MANGO} client={unused} clients={clients} agents={agents} inherited overridden editable onChanged={() => {}} />);
  match(overridden, /Overridden/); doesNotMatch(overridden, /Override for this client/);
  const own = renderToStaticMarkup(<RuleRow rule={rule({ clientId: MANGO })} scope={MANGO} client={unused} clients={clients} agents={agents} editable onChanged={() => {}} />);
  match(own, /Client override/); match(own, /Turn off here/); match(own, />Edit</); match(own, /History/);
  const readOnly = renderToStaticMarkup(<RuleRow rule={CALC} scope={null} client={unused} clients={clients} agents={agents} editable={false} onChanged={() => {}} />);
  match(readOnly, /Calculation/); match(readOnly, /our cost per booking/); doesNotMatch(readOnly, />Edit</); doesNotMatch(readOnly, />Retire</);
  const learned = renderToStaticMarkup(<RuleRow rule={rule({ sourceProposalId: '00000000-0000-4000-8000-0000000000f1', migratedFrom: { table: 'reporting_rule' } })} scope={null} client={unused} clients={clients} agents={agents} editable onChanged={() => {}} />);
  match(learned, /From learning/); match(learned, /Migrated/);
});

test('kind-specific forms: answer asks for an instruction, calculation reuses the measure fields and synthetic preview', () => {
  const answer = renderToStaticMarkup(<RuleEditorForm client={unused} clients={clients} agents={agents} scope={MANGO} rule={null} fixedKey={null} initial={emptyRuleForm('answer')} onCancel={() => {}} onSaved={() => {}} />);
  match(answer, /Answer rule for Mango\./); match(answer, /Instruction/); match(answer, /Applies when/); match(answer, /Mira/); match(answer, /Key/); match(answer, /Add rule/);
  doesNotMatch(answer, /Worked example/);
  const workflow = renderToStaticMarkup(<RuleEditorForm client={unused} clients={clients} agents={agents} scope={null} rule={null} fixedKey={null} initial={emptyRuleForm('workflow')} onCancel={() => {}} onSaved={() => {}} />);
  match(workflow, /Workflow rule for the agency\./); match(workflow, /Steps/);
  const calc = renderToStaticMarkup(<RuleEditorForm client={unused} clients={clients} agents={agents} scope={null} rule={CALC} fixedKey={CALC.ruleKey} initial={formFromRule(CALC)} onCancel={() => {}} onSaved={() => {}} />);
  match(calc, /Calculation rule for the agency\./); match(calc, /Measure/); match(calc, /Worked example/); match(calc, /Synthetic/);
  match(calc, /30\.00 USD per booking/); match(calc, /Compare with what one client uses today/); match(calc, /No client data is read/); match(calc, /The name cannot change/); match(calc, /Save version/);
  doesNotMatch(calc, />Instruction</);
  const override = renderToStaticMarkup(<RuleEditorForm client={unused} clients={clients} agents={agents} scope={MANGO} rule={null} fixedKey="answer.collections_first" initial={formFromRule(rule({}))} onCancel={() => {}} onSaved={() => {}} />);
  match(override, /replaces the agency version for this client only/); match(override, /Save override/);
});

test('the panel loads without calling the api during render', () => {
  match(renderToStaticMarkup(<RulesPanel client={unused} clients={clients} agents={agents} owner canEdit={() => true} />), /aria-label="Loading"/);
});

test('a clause typed with its own "When" is not shown as "When When"', () => {
  strictEqual(whenClause('When answering any question about leads'), 'answering any question about leads');
  strictEqual(whenClause('  when a report shows booking value'), 'a report shows booking value');
  strictEqual(whenClause('a report shows booking value'), 'a report shows booking value');
  strictEqual(whenClause('whenever leads are counted'), 'whenever leads are counted');
  const html = renderToStaticMarkup(<RuleRow rule={rule({ appliesWhen: 'When a report shows booking value' })} scope={null} client={unused} clients={clients} agents={agents} editable onChanged={() => {}} />);
  match(html, /When a report shows booking value/);
  doesNotMatch(html, /When When/);
});
