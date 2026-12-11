# statespec: launch new states on Salesforce without copying flows

statespec keeps what differs between states in small typed spec files, one per state, and compiles them into Custom Metadata records that one set of flows and Apex reads at run time. It also scans a Salesforce repo for the copies you already have: per-state flows, record types, fields and validation rules, with the constants that drifted between them.

Free companions: the [multi-state launch playbook](https://www.getclientell.com/guides/salesforce-multi-state-launch) explains the method, and the [free browser scanner](https://www.getclientell.com/salesforce-tools/state-copy-scanner) runs the same scan in your browser. Your files stay on your machine.

## Quickstart

```bash
git clone https://github.com/Clientell-Ai/statespec && cd statespec
npm install          # builds the CLI
node dist/cli.mjs scan /path/to/your/force-app
```

You get a copy-debt score from 0 to 100, the groups of components that are copies of each other, the values that differ between the copies, and a draft spec per state. Nothing is sent anywhere and nothing is changed.

```bash
node dist/cli.mjs init            # specs/base, a sample state, AGENTS.md, statespec.json
node dist/cli.mjs check
node dist/cli.mjs plan specs/states/GA.spec --out force-app/main/default
```

Needs Node 20.19+, 22.12+ or 24+. No account, no org login, no runtime dependencies.

The npm package is not published yet. Until it is, run the CLI from a clone as shown above. To build from source, use Node 20.19+, 22.12+ or 24+ (supported even-numbered releases).

From another project, replace `dist/cli.mjs` with the full path to your clone's CLI, for example `node "/path/to/statespec/dist/cli.mjs" check`. The CLI prints follow-up commands for POSIX shells with that path filled in. If you prefer a global `statespec` command, run `npm link` from the installed clone and make sure npm's global bin directory is on your `PATH`. Linking is optional.

## The problem

Most multi-state orgs launch a state by copying the last one. Each state gets its own record type, layout, intake flow and validation rules. A rule that is the same everywhere then lives in eight places. When it changes, someone edits eight flows and misses one. AI coding tools make each copy in minutes, and review does not get faster.

statespec splits the two things apart. What differs by state goes into a typed file. How the platform works goes into an engine you build once. A new state in a supported program adds rules and test data without copying flows, Apex classes or fields. State-specific org setup can still be needed.

## The language in one example

> The specs in `examples/` show the shape of real state rules. Rates, dates and document ids are illustrative unless a cited source says otherwise. Check your state manual and payer contracts before you use any value.

The base file declares the kinds of rule every state must answer. Engineering owns it and it changes rarely.

```
spec base.home_care version 4

type Relation = parent | child | spouse | sibling | grandchild | other_relative
type Vendor   = Sandata | HHAeXchange | Tellus | CareBridge | LaSRS
type EvvModel = open(aggregator: Aggregator)
              | state_vendor(vendor: Vendor, alternates_allowed: Bool)
              | payer_split(ffs: Vendor, managed_care: Vendor)
              | required(existing_and_change_of_ownership_by: Text, new_applications_from: Text)
              | not_required(reason: live_in | daily_rate)

rule caregiver.paid_relations : set<Relation>  owner compliance
rule caregiver.training_hours : Hours per year owner compliance default 20
rule evv                      : EvvModel dated owner integrations
rule billing.rate             : Money per billing.unit dated owner finance
                                keyed by payer, tier
rule billing.caregiver_share  : Percent floor owner finance
```

A state file sets values. Every value has a type, and a source where it matters.

```
state GA "Georgia" extends base.home_care

program SFC "Structured Family Caregiving"
  caregiver.paid_relations = {parent, child, sibling, grandchild, other_relative}
      source doc("GA-SFC-program-rules")
  evv = required(existing_and_change_of_ownership_by: "2027-09-01", new_applications_from: "2027-03-31") from 2026-09-01
      source doc("GA-DCH-EDWP-PSS-2026-10-01-1417.2.15.3")
  billing.rate[payer: medicaid_ffs] = 110.39 per day   from 2026-01-01
      source doc("GA-SFC-rate-notice")
  billing.caregiver_share >= 60%
      source doc("GA-SFC-program-rules")
```

Georgia's SFC provider policy took effect on 1 September 2026 and requires electronic visit verification. Existing and change-of-ownership providers must comply by 1 September 2027. New providers applying on or after 31 March 2027 must comply at application. Source: Georgia DCH EDWP (CCSP and SOURCE) Personal Support Services manual, version 1 October 2026, sections 1417.2.15 and 1417.2.15.3. The April 2026 announcement was a proposal. These dates describe provider policy, not when claims might be denied.

Seven rules govern the language:

1. Every value has a type. `billing.rate = "110"` fails, as does a vendor outside the base's allowed list.
2. Rules have owners. By default (`requireSource: "policy"`), explicit non-pending sets, members with fields and values of dated, keyed or floor rules need a source; other values can pass without one. `"all"` requires a source for every explicit non-pending value. `"none"` never requires a source. Defaults and `pending` values do not need one in any mode.
3. Sets are written out in full. There is no "everyone except", so a member added to the base never reaches a state by accident.
4. A state sets values. It cannot invent a kind of rule. New kinds go into the base as an engine change.
5. `pending` is a real value. It blocks the deploy for the dates it covers and names its owner.
6. Dated rules keep their history. A rate change is a new line with `from`, not an edit. The compiler rejects overlaps and gaps.
7. Keys and floors are explicit (`billing.rate[payer: mco("Plan A")]`, `>= 60%`). A state extends the base, never another state.

The full grammar is in [docs/language.md](docs/language.md).

## Commands

Every command takes `--json`.

### `node dist/cli.mjs check [files]`

Parses and type-checks specs. Errors show file, line, column and a caret.

```
LA.spec:11:54  evv = state_vendor(LaSRS, alternates_allowed: yes, attestation: required)
                                                                  ^^^^^^^^^^^
  EvvModel.state_vendor has no field "attestation".
  This is a new kind of rule. A state file cannot add it.

  Next    open an engine change "evv.attestation" (owner: integrations)
  Graph (configured engineMap): 2 engine parts: EVV_Visit_Sync, Provider_Onboarding
          0 states set it today

Pending  4 values block plan and deploy until set
  AZ ALTCS  caregiver.training_hours (compliance)
  AZ ALTCS  billing.rate[payer: medicaid_ffs] (finance)
  PA PAS  billing.rate[payer: medicaid_ffs] (finance)
  PA PAS  billing.rate[payer: mco("Plan A")] (finance)

5 spec files checked: 1 error, 4 pending
```

The `Graph (configured engineMap)` line is based on your `statespec.json`, not live org data. See [docs/language.md](docs/language.md).

### `node dist/cli.mjs plan <state.spec> [--out <dir>] [--as-of YYYY-MM-DD]`

Prints the deploy plan. With `--out` it writes the Custom Metadata type definitions (`State__mdt`, `State_Program_Rule__mdt`, `State_Rule_Test__mdt`) and one record per rule line in source format, ready for `sf project deploy start`. It writes nothing while values are pending. Exit code 2 means blocked.

```
Arizona · ALTCS Attendant Care · 24 rules (17 defaults, 7 set here)
Custom Metadata output (when unblocked)
  +  1  state record            State__mdt.AZ
  + 24  rule records            State_Program_Rule__mdt.AZ_ALTCS_*
  + 24  test cases              data-driven, one per rule
  EVV route: open(aggregator: AHCCCS)
Manual steps (not generated)
  Set up named credentials as needed: EVV_AHCCCS_AZ (set secrets by hand).
  Add AZ to the State global value set; also assign the new value to record types (manual step) on objects that use them.
  Create public group Care_Team_AZ.
  Set up sharing rules for State__c = AZ on Caregiver_Application__c, Visit__c, Authorization__c.
Differs from nearest state (PA)
  evv     PA  payer_split(ffs: Sandata, managed_care: HHAeXchange)
          AZ  open(aggregator: AHCCCS)
Blocked  2 rules pending: billing.rate (finance), caregiver.training_hours (compliance)
         Owners to notify. Deploy waits until both are set.
```

`--out` generates only Custom Metadata type and field definitions and Custom Metadata records. The plan lists picklist values, record type assignments, public groups, sharing rules and named credentials as manual steps. Create those by hand or with your own pipeline. Set named credential secrets separately.

`--as-of` is the deploy date. A pending value that starts after that date does not block. Without it, the CLI uses today.

### `node dist/cli.mjs diff <a.spec> <b.spec>`

A business-level diff of two states.

```
Georgia (GA) vs Pennsylvania (PA) · base.home_care v4 · 4 of 25 rule lines differ

program SFC (GA) vs PAS (PA)
  evv                                 GA  required(existing_and_change_of_ownership_by: "2027-09-01", new_applications_from: "2027-03-31") from 2026-09-01
                                      PA  payer_split(ffs: Sandata, managed_care: HHAeXchange)
  billing.unit                        GA  day
                                      PA  quarter_hour
  billing.rate[payer: medicaid_ffs]   GA  110.39 per day from 2026-01-01
                                      PA  pending
  billing.rate[payer: mco("Plan A")]  GA  (none)
                                      PA  pending
```

### `node dist/cli.mjs scan <sfdx-dir>`

Finds state copies in Salesforce metadata and reports how many files it recognized or skipped. It exits 1 without a score when it recognizes no metadata. The same files give the same score and findings.

```
statespec scan · 34 files · 31 components · 4 states (GA, IN, NC, TN)

Coverage  31 recognized · 3 skipped (3 unsupported, 0 unread)

Copy-debt score  87 / 100  (severe)
  name coverage 30/30 · duplication 34/40 · state branching 17/20 · drift 6/10

Totals
  23 components carry a state in the name or label
  6 of 7 flows are named for a state, 7 test a state field against a state value
  4 record types, 3 validation rules and 3 fields are per state
  8 copy groups, 15 redundant copies, 8 constants that differ between copies

Copy groups (8)
  g1  flow Caregiver_Intake_* · 4 members · 73% similar · drifted
      Caregiver_Intake_GA, Caregiver_Intake_IN, Caregiver_Intake_NC, Caregiver_Intake_TN
      Values that differ between the copies:
        GA_Training_Hours__c       GA 40.0 · IN 20.0 · TN 32.0
        Relationship__c            GA spouse · IN spouse · TN sibling
      NC differs in structure: + decisions $Record.Background_Flag__c EqualTo ; + decisions $Record.Training_Hours__c GreaterThanOrEqualTo ; - decisions $Record.<ST>_Training_Hours__c GreaterThanOrEqualTo
  g2  flow Visit_Reminder_* · 2 members · 100% similar · near-copy
      Visit_Reminder_GA, Visit_Reminder_TN
      Values that differ between the copies:
        Reminder_Hours__c          GA 24.0 · TN 48.0
  g3  validationRule *_Training_Hours_Min · 3 members · 100% similar · near-copy
      GA_Training_Hours_Min, IN_Training_Hours_Min, TN_Training_Hours_Min
      Values that differ between the copies:
        errorMessage               GA Georgia caregivers need at least 40 training hours. · IN Indiana caregivers need at least 20 training hours. · TN Tennessee caregivers need at least 32 training hours.
        GA_Training_Hours__c       GA 40 · IN 20 · TN 32
  g4  recordType *_Caregiver · 4 members · 80% similar · drifted
      GA_Caregiver, IN_Caregiver, NC_Caregiver, TN_Caregiver
      TN differs in structure: + pv=Relationship__c:spouse ; - pv=Relationship__c:sibling
  g5  field *_Training_Hours · 3 members · 100% similar · near-copy
  ...
```

Options: `--draft-dir <dir>` writes the draft specs, `--allow IN,OR,CO` marks tokens that are words in your org, `--threshold 0.8` tunes flow similarity, `--fail-over 40` exits 1 above a score (for CI).

### `node dist/cli.mjs names <sfdx-dir>`

Checks the engine rule "no state code in any component name, flow condition or Apex literal". Codes that are also ordinary words (`IN`, `OR`, `PA`, `CO`) are warnings. Put the ones that are words in your org into `namingAllow` in `statespec.json`.

## How the scanner decides

- **State tokens.** A code counts only as a whole two-letter capital token. `Caregiver_Intake_GA`, `GA_Training_Hours__c` and `GAIntake` match. `INTAKE`, `Lead_ID__c` and `Hospital` do not.
- **Ambiguous codes.** `IN`, `OR`, `PA`, `CO`, `LA`, `ID` and a dozen more are also words. They count only when siblings back them up (`Intake_GA`, `Intake_TN`, `Intake_IN`), or when a state field is compared with that value.
- **Flow copies.** Names, labels, locations and descriptions are dropped for the similarity comparison. Each flow becomes a set of element signatures and connector edges. A copy group must span at least two detected states. Same stem with a lower similarity score is reported as drifted.
- **Constants.** Literals are aligned across the copies. Where they differ, the scan lists them. A value that is just each copy's own state code is marked as a state selector and is not counted as a rule.
- **Score.** `round(30*nameCoverage + 40*duplication + 20*stateBranching + 10*drift)`. The terms are in [docs/api.md](docs/api.md#copy-debt-score). Bands: 0 to 19 low, 20 to 39 moderate, 40 to 59 high, 60 and up severe.

## The engine pattern

The engine is ordinary Salesforce with one rule: nothing in it may know the name of a state. See [`examples/engine`](examples/engine).

| Concern | Copy pattern | Engine pattern |
| --- | --- | --- |
| Automation | An intake flow per state | One entry point per object. Before-save flow checks the effective EVV rule and stamps the flag. Apex reads `RuleService`. |
| Fields | `GA_Training_Hours__c`, `TN_Training_Hours__c` | One field for the fact, one rule record for the requirement |
| Record types | One per state | One per real process difference. State is a field. |
| Validation | A rule per state | Only for rules true everywhere. State rules run in the entry point. |
| EVV | A sync job per state | One interface, one adapter per vendor. The rule picks the adapter. |
| Billing | Codes and rates in formulas | Rule records, dated, keyed by payer |
| Access | Profiles cloned per state | Permission sets per job. Sharing rules on a stored `State__c` field to a public group per state. |
| Naming | State codes in API names | None. State codes appear only in data. The `names` command checks it. |

Platform facts that shape it:

- Custom Metadata records deploy with your metadata, so rules move through sandboxes and live in source control.
- Apex reads rules with one SOQL query, not `getAll()` or `getInstance()`, because those return only the first 255 characters of each field and would cut long `Value__c` text. A SOQL query on custom metadata that includes a long text area field counts toward the Apex SOQL limit. `RuleService` caches the query in a static map for the transaction and is also an `@InvocableMethod`. It takes the first effective match for a key, falling back to the first effective wildcard. The compiler rejects overlapping windows for the same rule and key. Unlike the Flow, `RuleService` does not reject overlapping metadata entered by hand. `getRaw` returns `null` for missing or pending rules.
- The before-save example uses one bulkifiable Get Records step, filtered only by the fixed `Rule_Path__c = 'evv'`. It loops over that collection in memory, using each application's state and program and today's date. Both date bounds are inclusive. Only one effective, non-pending `not_required` rule can clear the flag. Missing, pending, malformed or overlapping rules and lookup faults leave EVV required.
- There are no queries in the loop and no per-record lookup filters. Salesforce can share the lookup across a Flow bulk execution, but Flow has no transaction cache across separate trigger batches. The example uses a Flow because the collection only holds EVV rows and a before-save Flow cannot call invocable actions or subflows.
- Apex cannot insert Custom Metadata with DML. That is why `plan --out` writes metadata files.
- A production deploy with no Apex runs no tests by default. Pin `RunLocalTests` for spec deploys so the data-driven rule tests always run.
- Keep rates that finance changes on a schedule in a custom object with effective dates, not in Custom Metadata.

`plan --out` also writes one `State_Rule_Test__mdt` record per rule line. The single test class `RuleSpecTest` reads them and checks the deployed rule against the spec. A new state adds test data, not test classes.

To test the active Flow in a disposable scratch org, run these commands from `examples/engine`. Do not deploy `test-fixtures` to a shared or production org.

```bash
sf project deploy start --source-dir force-app --source-dir test-fixtures --target-org <scratch-alias>
sf apex run test --tests CaregiverApplicationFlowTest,RuleServiceTest --target-org <scratch-alias> --wait 10
```

## Rules file for AI coding tools

`node dist/cli.mjs init` writes this to `AGENTS.md`. Put it where your tool reads instructions: `CLAUDE.md` for Claude Code, `AGENTS.md` for Codex, `.cursor/rules/` for Cursor, `.vibes/rules/` for Agentforce Vibes. Rules 3, 4 and 6 to 10 work today in any org.

```markdown
# Salesforce multi-state rules for AI tools

## Before you write anything
1. A state launch or state rule change is a change to specs/states/<STATE>.spec.
   Do not create or edit flows, Apex, fields or record types for one state.
2. If the change needs a value the base types do not allow, stop.
   Write an engine change proposal in docs/engine-changes/. Do not work around it.
3. Never copy a component from one state to make another.

## When you change the engine
4. No state code or state name in any API name, label, flow decision or Apex literal.
5. Read state rules only through RuleService (Apex or invocable action) or the
   object's one before-save flow querying State_Program_Rule__mdt.
6. One entry point per object: one trigger, or one record-triggered flow per context.
   Add a subflow or a handler method, never a second trigger flow.
7. Every Apex query and DML is bulk-safe. No SOQL or DML inside loops.
8. Read records WITH USER_MODE. Read rule records in system mode through RuleService.
9. Every flow element that can fail has a fault path to the shared error handler.
10. No hardcoded IDs, picklist values or URLs. Check picklist values against the org.

## Before you finish
11. From this project, run `node "/path/to/statespec/dist/cli.mjs" check` (use the
    path to your installed statespec clone), `sf code-analyzer run`, and the tests
    for every touched rule.
12. In the PR, list every rule touched and the source document for each change.
13. If you cannot tell whether something is state-specific, ask. Do not guess.
14. Never put production data, PHI, or patient or caregiver records in specs,
    test data, prompts or fixtures. Use synthetic data. Partial and Full
    sandboxes copy production records and hold PHI.
```

Rule 3 matters most. Most copy-paste debt starts with a reasonable "start from the last state".

## Fold the copies you already have

1. Run `node dist/cli.mjs scan /path/to/your/force-app` from the clone and read the copy groups.
2. A group with the same structure and different constants is a rule. A group with a different structure is a real process difference, or a bug in one copy.
3. Write the draft specs (`--draft-dir`). Every value is `pending` with `source "TODO"`, and the value seen in the copy is in a comment. Differences with no source are questions for compliance.
4. Build the engine for the capability with the most copies. Run it next to the old copies and compare. Switch the state closest to the base first. Retire a copy once nothing depends on it.

## Use it in a website or a worker

The core has no Node imports. `dist/browser.mjs` exports `parseSpec`, `checkSpecs`, `planSpec`, `diffSpecs` and `scanMetadata`, with types. See [docs/api.md](docs/api.md).

```ts
import { scanMetadata } from 'statespec';
const report = scanMetadata(files); // files: { path: string; content: string }[]
```

## Going further

statespec works on repo metadata. A repo shows what exists. It does not show what the org runs. Four things sit outside this package:

- **The live org graph.** Active flow versions, real usage, permissions, data shape and Setup-only changes, rebuilt after every deploy.
- **The compiler in your pipeline.** Type checks resolved against the graph, impact plans and test generation, wired into your CI and your AI tools.
- **Folding existing copies.** An element-by-element diff of every state's flows, rules and fields, turned into draft specs with the open questions marked for compliance.
- **The engine build.** Done with your team, handed over with the specs, the rules file and the gates in place.

Clientell AI builds the live org graph and the managed version of this. The free Salesforce Health Check covers what a repo cannot show and asks before changing anything in production: https://www.getclientell.com/salesforce-health-check

## FAQ

**How do I handle state-specific rules in Salesforce without record types per state?**
Make state a field, not a record type. Keep one record type per real process difference, such as pediatric versus adult. Put the state's requirements in Custom Metadata records keyed by state and program, and read them from one entry point per object. The `plan` command generates those records.

**Why is copying a flow for each state a problem?**
A rule that is the same everywhere ends up in every copy. A change needs one edit per state and a missed edit shows up as a wrong decision in production. Copies also drift: after a year nobody can say how Georgia differs from Indiana without opening both flows. The `scan` command lists the differences.

**How do I find the copies I already have?**
Run `node dist/cli.mjs scan ./force-app` from a clone. It matches state codes in API names and labels with a strict token match, finds flows that test a state field, and compares flows by structure (element types, connectors, field references) so renamed copies still group together.

**Does this replace flows and Apex?**
No. The engine is ordinary flows and Apex. What changes is that the engine contains no state names. It reads each state's rules as data.

**Should state rules be Custom Metadata, Custom Settings or a custom object?**
Policy rules that need review and should move with a release belong in Custom Metadata. Values that finance changes on a schedule, such as rates, belong in a custom object with effective dates and approvals. statespec generates Custom Metadata and supports dated lines so the shape carries over.

**What if one state needs a step the others do not have?**
That is a new kind of rule. The compiler rejects it in the state file and tells you to open an engine change. You build the step once, as a subflow chosen by a rule, and the next state that needs it sets the rule.

**Can I run this on Salesforce DX source format?**
Yes. `scan` reads the source format (`force-app/main/default/...`). The older Metadata API names (`.flow`, `.object`) work too.

**Is it safe to point an AI tool at the spec files?**
That is the idea. A spec is a few dozen typed lines, and the compiler rejects wrong types, unknown rules and missing sources before anything deploys. The compiler cannot tell a wrong rate from a right one, which is why every value carries a source and the rule diff goes to a person.

**Do you read my data?**
No. `scan` reads metadata files you point it at. It makes no network calls.

## Repository layout

```
src/core        parser, checker, planner, diff, scanner. No Node imports.
src/cli         the statespec command
src/browser.ts  entry for dist/browser.mjs
examples/specs  base.home_care, GA, PA, AZ (blocks on pending), LA (fails on a new kind of rule)
examples/copy-org   a synthetic copy-per-state SFDX project to scan
examples/engine     Custom Metadata types, RuleService, tests, a before-save flow
docs            language reference and browser API
```

Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). License: Apache-2.0. Spec values in the examples follow public program pages as of December 2026 and show the shape of a spec. They are not billing guidance.
