# Browser API

`dist/browser.mjs` is an ES module with no Node imports and no runtime dependencies. It runs in a browser, a web worker, Deno, Bun or Node 18 and later. Types ship in `dist/browser.d.ts`.

```ts
import { scanMetadata, formatScanReport } from 'statespec'; // or a vendored copy: import ... from './browser.mjs'

const report = scanMetadata([
  { path: 'force-app/main/default/flows/Caregiver_Intake_GA.flow-meta.xml', content: xmlText },
  { path: 'force-app/main/default/flows/Caregiver_Intake_IN.flow-meta.xml', content: xmlText2 }
]);
console.log(report.score?.value ?? 'No Salesforce metadata recognized', report.copyGroups.length);
```

Everything is synchronous and deterministic. The same input always gives the same output. No call touches the network or the file system.

## Exports

```ts
parseSpec(source: string, path?: string): ParseResult
checkSpecs(files: SpecFile[], options?: CheckOptions): CheckResult
planSpec(files: SpecFile[], target: string, options?: PlanOptions): PlanResult
diffSpecs(files: SpecFile[], a: string, b: string, options?: CheckOptions): DiffResult
scanMetadata(files: MetadataFile[], options?: ScanOptions): ScanReport
```

Helpers: `formatScanReport(report, topFindings?)`, `formatDiagnostic(d)`, `formatDiagnostics(ds)`, `checkNaming(files, options?)`, `valueJson(v)`, and the constant `SCORE_FORMULA`. `formatScanReport` returns plain text without CLI commands.

## scanMetadata

### Input

```ts
interface MetadataFile {
  /** Path inside the project. The file extension decides what the file is. */
  path: string;
  /** File text, or null if intentionally not read. */
  content: string | null;
}

interface ScanOptions {
  /** Flows at or above this structural similarity (0 to 1) form one copy group. Default 0.75. */
  similarityThreshold?: number;
  /** Flows with fewer elements than this are not compared. Default 3. */
  minFlowElements?: number;
  /** Tokens that are never read as a state code, for example ["IN", "OR", "CO"]. */
  allow?: string[];
  /** How many findings formatScanReport prints. Default 10. */
  topFindings?: number;
}
```

Recognised file types, by path suffix: `.flow-meta.xml` (flows), `.object-meta.xml`, `.field-meta.xml`, `.recordType-meta.xml`, `.validationRule-meta.xml`, `.layout-meta.xml`, `.permissionset-meta.xml`, `.profile-meta.xml`, `.flexipage-meta.xml`, `.report-meta.xml`, `.cls` and `.trigger`. The older Metadata API names (`.flow`, `.object`, `.layout`, `.permissionset`, `.profile`) work too. A `.object` file may hold its fields, record types and validation rules inline. Other files are counted in `totals.ignoredFiles`. A file that is not well-formed XML, or a supported file with `null` content, goes to `skipped` and the scan goes on. Coverage is for supplied files only: `files = recognizedFiles + ignoredFiles + skippedFiles`.

Object-folder paths matter. A field at `objects/Caregiver_Application__c/fields/GA_Training_Hours__c.field-meta.xml` belongs to `Caregiver_Application__c`.

### Output

```ts
interface ScanReport {
  tool: 'statespec';
  version: string;
  status: 'scored' | 'no-metadata';
  totals: {
    files: number; recognizedFiles: number; ignoredFiles: number; skippedFiles: number;
    components: number; byKind: Record<string, number>;
    statesDetected: string[];            // two-letter codes
    stateNamedComponents: number;        // a state in the API name or label
    flows: number; flowsStateNamed: number;
    flowsTestingState: number;           // a state field compared with a state value
    recordTypesPerState: number; validationRulesPerState: number; fieldsPerState: number;
    componentsTestingState: number;
    copyGroups: number; redundantCopies: number;
    driftedConstants: number;            // values that differ between copies, state selectors excluded
  };
  score: {
    value: number;                        // 0 to 100
    band: 'low' | 'moderate' | 'high' | 'severe';
    breakdown: { nameCoverage: number; duplication: number; stateBranching: number; drift: number }; // each 0 to 1
    formula: string;                      // the documented formula, as text
  } | null;                               // null when no components were recognized
  states: { code: string; name: string; components: number }[];
  copyGroups: CopyGroup[];
  stateBranches: StateBranch[];
  findings: Finding[];                    // sorted: high, medium, low
  drafts: { base: DraftFile; states: DraftFile[] };
  skipped: { path: string; reason: string }[];
  limits: { items: string[]; text: string; url: string };   // what a repo scan cannot see
}

interface CopyGroup {
  id: string;                             // g1, g2, ...
  kind: 'flow' | 'object' | 'field' | 'recordType' | 'validationRule' | 'layout' | 'permissionSet' | 'profile' | 'apex' | 'flexiPage' | 'report' | 'other';
  stem: string;                           // for example "Caregiver_Intake_*"
  members: { path: string; name: string; kind: string; state: string | null; label: string }[];
  states: string[];
  similarity: { min: number; avg: number } | null;   // null when members have no structure to compare
  verdict: 'near-copy' | 'drifted' | 'different-structure' | 'name-pattern';
  constants: {
    key: string; context: string; location: string;
    values: Record<string, string | null>;           // per state; null = this copy has no such value
    stateSelector: boolean;                          // true when each copy holds its own state code
  }[];
  structuralDifferences: { member: string; extra: string[]; missing: string[] }[];
}

interface Finding {
  id: string;
  severity: 'high' | 'medium' | 'low';
  kind: 'copy-group' | 'drifted-constants' | 'state-branching' | 'record-type-per-state' | 'state-named-components' | 'duplicate-fields';
  title: string; detail: string; paths: string[]; states: string[];
}

interface StateBranch { path: string; name: string; kind: string; where: string; field: string; value: string; state: string }
interface DraftFile { path: string; content: string }
```

`limits` is the "What this scan cannot see" block: active flow versions, real usage, permissions, data, Setup-only changes and run-time dependencies. `limits.url` points at the free Salesforce Health Check, which asks before changing anything in production. Show the block next to the score.

### Copy-debt score

```
score = round(30*nameCoverage + 40*duplication + 20*stateBranching + 10*drift)

nameCoverage   = min(1, 4 * stateNamedComponents / components)
duplication    = 1 - exp(-redundantCopies / 8)
stateBranching = 1 - exp(-componentsTestingState / 6)
drift          = 1 - exp(-driftedConstants / 10)
```

Only groups spanning at least two detected states count toward duplication and drift. `redundantCopies` is the sum of (members - 1) over all such groups whose verdict is not `different-structure`. Bands: 0 to 19 low, 20 to 39 moderate, 40 to 59 high, 60 to 100 severe.

### How the scanner decides

- **State tokens.** Names and labels split on `_`, spaces, hyphens, camel case and digits. A code counts only as a whole two-letter capital token, so `Caregiver_Intake_GA`, `GA_Training_Hours__c` and `GAIntake` match, and `INTAKE`, `Lead_ID` and `Hospital` do not. Full names (`Georgia`, `North Carolina`) match as whole words, longest first.
- **Ambiguous codes.** `IN`, `OR`, `ME`, `OK`, `HI`, `ID`, `AS`, `DE`, `CO`, `PR`, `PA`, `MA`, `LA`, `AL`, `MS`, `MD`, `NE`, `AR`, `SC` and a few more are also ordinary words. They count only when a family of similar names backs them up (`Intake_GA`, `Intake_TN`, `Intake_IN`), when the full state name appears, or when a state field is compared with that value.
- **State tests.** A flow start filter, decision condition or formula, a validation rule formula, a field formula or Apex code that compares a state-like field (`State`, `BillingState`, `Service_State__c`, `Province`, `Jurisdiction`) with a state code or name. Country fields (`BillingCountry`, `Country__c`) never count, so `CA` there is Canada. In Apex a single `=` is an assignment, so it counts only when the left side is a state-like field, as in a SOQL `WHERE` clause.
- **Flow similarity.** Names, labels, locations and descriptions are dropped. Each flow becomes a bag of element signatures (type, object, operators, field references with state tokens masked), connector edges between those signatures, and variable signatures. Similarity is the multiset Jaccard score of the two bags.
- **Constants.** Literal values are aligned by element signature and path across the members of a group. Where the values differ, the difference is listed. If every copy holds its own state code or name, the value is marked `stateSelector`.
- **Draft specs.** One draft file per state in a copy group, plus a draft base. Every value is `pending owner TODO` with `source "TODO"`, and the value seen in the copy is in a comment.

## Spec functions

`SpecFile` is `{ path: string; content: string }`. Pass the base file and every state file together. `checkSpecs` returns diagnostics with `file`, `line`, `col`, `length`, `message`, `details` and the source line, so a page can draw its own caret. `formatDiagnostic` renders the terminal form.

`planSpec(files, target, options)` returns the plan text, the pending values that block the deploy, the nearest state and `files`: the generated Custom Metadata type definitions, records and test cases as `{ path, content }` pairs relative to the package directory. `files` is empty when the plan is blocked or the spec has errors. Set `options.asOf` to a date (YYYY-MM-DD). Without it, every pending value blocks.

`diffSpecs(files, a, b)` takes two state file paths or two state codes.
