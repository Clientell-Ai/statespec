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
