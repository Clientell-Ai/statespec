# Language reference

A spec file is plain text. There are two kinds: a base file (starts with `spec`) and a state file (starts with `state`). Comments start with `#` and run to the end of the line. Whitespace and indentation do not matter, except that a statement starts at the beginning of a line.

## Grammar

```
file        = base | state

base        = "spec" PATH "version" INT  { typeDecl | ruleDecl }
state       = "state" CODE STRING "extends" PATH  { program }

typeDecl    = "type" NAME "=" variant { "|" variant }
variant     = NAME [ "(" field { "," field } ")" ]
field       = NAME ":" fieldType
fieldType   = typeRef | NAME "|" NAME { "|" NAME }        # inline set of names
typeRef     = BUILTIN | NAME | "set" "<" NAME ">" | "Every" "<" UNIT ">" | NAME "+" NAME

ruleDecl    = "rule" PATH ":" typeRef { ruleOption }
ruleOption  = "per" (NAME | PATH)        # unit: a word, or another rule such as billing.unit
            | "dated"                    # the rule keeps dated lines
            | "floor"                    # the value is a minimum
            | "keyed" "by" NAME { "," NAME }
            | "default" value
            | "owner" NAME               # required, exactly once

program     = "program" CODE STRING { assignment }
assignment  = PATH [ "[" key { "," key } "]" ] ( "=" | ">=" ) value { clause }
key         = NAME ":" value
clause      = "per" NAME
            | "from" DATE | "until" DATE
            | "source" ( STRING | "doc" "(" STRING ")" )
            | "watch" "doc" "(" STRING ")" [ "owner" NAME ]
            | "owner" NAME

value       = "pending"
            | STRING                     # Text
            | NUMBER                     # Money, Hours, Int, Decimal
            | NUMBER "%"                 # Percent
            | "yes" | "no"               # Bool
            | NAME                       # a member of an enum type
            | NAME "(" arg { "," arg } ")"   # a member with fields
            | "{" [ NAME { "," NAME } ] "}"  # set, written out in full
            | "every" INT UNIT           # Every<Days>, Every<Weeks>, Every<Months>
            | value "+" value            # NAME + { ... } for "A + B" types
arg         = [ NAME ":" ] value         # positional first, then named
```

`DATE` is `YYYY-MM-DD`. `CODE` is two capital letters for a state and any identifier for a program. `PATH` is names joined by dots, for example `caregiver.paid_relations`.

## Types

Built in: `Money` (decimal, not negative), `Percent` (`60%`, from 0% to 100%), `Hours`, `Int`, `Decimal`, `Bool` (`yes` or `no`), `Text` (a string in double quotes).

Dates are syntax for `from` and `until`, not a value type. The example `required(...)` deadlines are ISO date strings typed as `Text`; the compiler does not validate them as dates.

Declared in the base:

```
type Vendor  = Sandata | HHAeXchange | Tellus          # enum: a fixed list of names
type EvvModel = open(aggregator: Aggregator)           # a member with fields
              | not_required(reason: live_in | daily_rate)
```

- `set<Relation>` holds members of an enum. A set must be written out: `{parent, child}`. `all - {spouse}` is a compile error, so a member added to the base never reaches a state by accident.
- `Every<Days>` is a recurring interval, written `every 60 days`.
- `HcpcsCode + Modifiers` is a pair: one member of the first enum and a set of the second, written `T1019 + {U1, U2}`. This is how the playbook's "code plus modifiers" is written in this implementation.
- A member with fields takes its first field by position, then the rest by name: `state_vendor(Tellus, alternates_allowed: yes)`. Every field is required.
- A key such as `payer` uses the type with the same name in capitals (`Payer`). If the base declares no such type, the key is an `Int` (for example `tier: 2`).

## Rule options

| Option | Meaning |
| --- | --- |
| `default V` | The value a program gets when it sets nothing. A rule with no default must be set by every program. A default cannot be `pending` and needs no source. |
| `per U` | The unit of the value. `per year` is a fixed word. `per billing.unit` takes the unit from that rule. A state may write `per day` after the value, and it must match. |
| `dated` | The rule accepts `from` and `until`. The compiler checks every key tuple: no overlap, no gap between lines. Before the first `from` the rule has no value. |
| `floor` | Written with `>=`. The value is a minimum, not a fixed value. |
| `keyed by a, b` | A line may carry `[a: x, b: y]`. A line with fewer keys is a wildcard. |
| `owner T` | The team that answers for the value. Pending values name it. |

## Values in a state file

```
caregiver.paid_relations = {parent, child}
    source doc("GA-SFC-program-rules")
evv = open(aggregator: Sandata) until 2026-08-31
    source doc("EXAMPLE-EVV-POLICY")
evv = pending from 2026-09-01 owner integrations
billing.rate[payer: mco("Plan A")] = 4.12 per quarter_hour from 2026-07-01
    source "Plan A contract, exhibit B"
billing.caregiver_share >= 60%
    source doc("GA-SFC-program-rules")
```

- `source doc("ID")` names a document in your own register. `source "text"` is also accepted.
- `requireSource: "policy"` (default) requires a source for explicit non-pending sets, members with fields, and values of dated, keyed or floor rules. Other values, such as an undated scalar, can be unsourced.
- `requireSource: "all"` requires a source for every explicit non-pending assignment. `"none"` does not require a source on any assignment. Defaults and `pending` values never need a source, even in `"all"`. The checker checks for a source citation, not whether the cited document exists or supports the value.
- `watch doc("ID") owner T` records a proposed change that is not in force yet. `plan` lists it under "Watching". It never blocks.
- `pending` is a value. A pending line blocks `plan --out` and deploy for the dates it covers. `--as-of` sets the day. A pending line that starts later is listed under "Later".

## Checks

| Code | Raised when |
| --- | --- |
| `unknown-rule` | The state sets a rule the base does not declare. This is a new kind of rule. |
| `unknown-field` | A member has no such field. This is a new kind of rule. The message names the engine change to open. |
| `wrong-type`, `unknown-member`, `out-of-range` | A value does not fit the type. |
| `missing-source` | An explicit non-pending assignment needs a source in the selected `requireSource` mode and has none. |
| `all-not-allowed` | A set uses `all`. |
| `missing-rule` | A program has no value for a rule that has no default. |
| `extends-state` | A state extends a state. |
| `range-overlap`, `range-gap`, `bad-range`, `bad-date` | Dated lines for one rule and key do not line up. |
| `needs-floor`, `not-floor`, `not-dated`, `not-keyed`, `unknown-key`, `wrong-unit` | A clause does not match the rule options. |

Errors print as `file:line:col`, the source line, and a caret line under the exact span.

## Generated Custom Metadata

`plan --out` writes `State__mdt`, `State_Program_Rule__mdt` and `State_Rule_Test__mdt` with their fields, one `State` record, and per rule line one `State_Program_Rule` record and one `State_Rule_Test` record. Names look like `GA_SFC_billing_rate_medicaid_ffs_f20260101`. A name over 40 characters is shortened with a hash so it stays unique and valid.

`Value__c` holds the value as JSON: an enum as `"day"`, a member with fields as `{"kind":"state_vendor","vendor":"Tellus","alternates_allowed":true}`, a set as `["parent","child"]`, a number as a bare number, an interval as `{"every":60,"unit":"days"}`, a pair as `{"code":"T1019","modifiers":["U1"]}`. `Value__c` and `Expected_Value__c` are Long Text Area fields (32768 characters). The checker gives the error `value-too-long` when a value is longer.

## statespec.json

```json
{
  "requireSource": "policy",
  "engineMap": { "evv": ["EVV_Visit_Sync", "Provider_Onboarding"] },
  "routes": [{ "rule": "evv", "label": "EVV route" }],
  "credentialPrefix": "EVV",
  "sharedObjects": ["Caregiver_Application__c", "Visit__c", "Authorization__c"],
  "namingAllow": ["IN", "OR", "CO"]
}
```

`engineMap` is a manually configured list of engine parts per rule. It fills the `Graph (configured engineMap)` line when `check` or `plan` reports a new kind of rule. These are names from your config, not a live org graph or a list of changes the compiler will deploy.
