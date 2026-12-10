/**
 * The only way engine code reads state rules.
 * Rule records are custom metadata. One SOQL query reads them, and the static map
 * below keeps it to one query per transaction. getAll() and getInstance() are not
 * used: they return only the first 255 characters of every field, which truncates
 * Value__c (LongTextArea, 32768). Salesforce counts a SOQL query on custom metadata
 * toward the Apex per-transaction SOQL limit (100) when the query includes a long
 * text area field, as this one does. See "Custom Metadata Allocations and Usage
 * Calculations" in Salesforce Help (custommetadatatypes_limits). Nothing in this
 * class knows the name of a state. A state is data.
 *
 * Call from Apex: RuleService.find(state, program, 'billing.rate', '{"payer":"medicaid_ffs"}', visitDate)
 * Call from Flow: the "Get state rule" invocable action.
 */
public with sharing class RuleService {

    public class RuleRequest {
        @InvocableVariable(label='State code' required=true) public String stateCode;
        @InvocableVariable(label='Program code' required=true) public String programCode;
        @InvocableVariable(label='Rule path' required=true) public String rulePath;
        @InvocableVariable(label='Key JSON (optional)') public String keyJson;
        @InvocableVariable(label='On date (optional, default today)') public Date onDate;
    }

    public class RuleResult {
        @InvocableVariable(label='Found') public Boolean found = false;
        @InvocableVariable(label='Is pending') public Boolean isPending = false;
        @InvocableVariable(label='Value JSON') public String valueJson;
    }

    // One entry per state, program and rule path. Dated and keyed lines share a list.
    @TestVisible private static Map<String, List<State_Program_Rule__mdt>> byRule;

    private static String keyOf(String stateCode, String programCode, String rulePath) {
        return stateCode + '|' + programCode + '|' + rulePath;
    }

    private static Map<String, List<State_Program_Rule__mdt>> index() {
        if (byRule == null) {
            useRecords([
                SELECT DeveloperName, State_Code__c, Program_Code__c, Rule_Path__c, Key_JSON__c,
                       Effective_From__c, Effective_To__c, Is_Pending__c, Value__c, Value_Type__c,
                       Comparator__c, Origin__c, Owner__c, Source__c, Source_Doc__c,
                       Spec_Version__c, Watch_Doc__c
                 FROM State_Program_Rule__mdt
                 ORDER BY Effective_From__c DESC NULLS LAST, DeveloperName ASC, Id ASC
            ]);
        }
        return byRule;
    }

    /** Replace the cached rules. Tests use this to run without deployed records. */
    @TestVisible
    private static void useRecords(List<State_Program_Rule__mdt> records) {
        byRule = new Map<String, List<State_Program_Rule__mdt>>();
        for (State_Program_Rule__mdt r : records) {
            String k = keyOf(r.State_Code__c, r.Program_Code__c, r.Rule_Path__c);
            if (!byRule.containsKey(k)) {
                byRule.put(k, new List<State_Program_Rule__mdt>());
            }
            byRule.get(k).add(r);
        }
    }

    @InvocableMethod(label='Get state rule' description='Reads one state rule record for a date and an optional key.' category='State rules')
    public static List<RuleResult> getRules(List<RuleRequest> requests) {
        List<RuleResult> out = new List<RuleResult>();
        for (RuleRequest q : requests) {
            out.add(find(q.stateCode, q.programCode, q.rulePath, q.keyJson, q.onDate));
        }
        return out;
    }

    public static RuleResult find(String stateCode, String programCode, String rulePath, String keyJson, Date onDate) {
        Date day = onDate == null ? Date.today() : onDate;
        RuleResult res = new RuleResult();
        List<State_Program_Rule__mdt> lines = index().get(keyOf(stateCode, programCode, rulePath));
        if (lines == null) {
            return res;
        }
        State_Program_Rule__mdt wildcard;
        for (State_Program_Rule__mdt r : lines) {
            Boolean fromOk = r.Effective_From__c == null || r.Effective_From__c <= day;
            Boolean toOk = r.Effective_To__c == null || r.Effective_To__c >= day;
            if (!fromOk || !toOk) {
                continue;
            }
            if (String.isNotBlank(keyJson) && r.Key_JSON__c == keyJson) {
                return toResult(r);
            }
            if (wildcard == null && String.isBlank(r.Key_JSON__c)) {
                wildcard = r;
            }
        }
        return wildcard == null ? res : toResult(wildcard);
    }

    private static RuleResult toResult(State_Program_Rule__mdt r) {
        RuleResult res = new RuleResult();
        res.found = true;
        res.isPending = r.Is_Pending__c == true;
        res.valueJson = r.Value__c;
        return res;
    }

    public static String getRaw(String stateCode, String programCode, String rulePath) {
        RuleResult result = find(stateCode, programCode, rulePath, null, null);
        return result.found && !result.isPending ? result.valueJson : null;
    }
}
