@IsTest
private class RuleServiceTest {

    private static State_Program_Rule__mdt line(String path, String value, String keyJson, Date fromDate, Date toDate, Boolean pending) {
        return new State_Program_Rule__mdt(
            DeveloperName = 'T_' + Math.abs(Crypto.getRandomInteger()),
            MasterLabel = 'Test line',
            State_Code__c = 'ZZ',
            Program_Code__c = 'TST',
            Rule_Path__c = path,
            Value__c = value,
            Key_JSON__c = keyJson,
            Effective_From__c = fromDate,
            Effective_To__c = toDate,
            Is_Pending__c = pending
        );
    }

    @IsTest
    static void picksTheLineInForOnTheDate() {
        RuleService.useRecords(new List<State_Program_Rule__mdt>{
            line('evv', '"old"', null, null, Date.newInstance(2026, 8, 31), false),
            line('evv', '"new"', null, Date.newInstance(2026, 9, 1), null, false)
        });
        System.assertEquals('"old"', RuleService.find('ZZ', 'TST', 'evv', null, Date.newInstance(2026, 8, 31)).valueJson);
        System.assertEquals('"new"', RuleService.find('ZZ', 'TST', 'evv', null, Date.newInstance(2026, 9, 1)).valueJson);
    }

    @IsTest
    static void picksTheKeyedLineAndFallsBackToTheWildcard() {
        RuleService.useRecords(new List<State_Program_Rule__mdt>{
            line('billing.rate', '110.39', '{"payer":"medicaid_ffs"}', null, null, false),
            line('billing.rate', '90', null, null, null, false)
        });
        System.assertEquals('110.39', RuleService.find('ZZ', 'TST', 'billing.rate', '{"payer":"medicaid_ffs"}', null).valueJson);
        System.assertEquals('90', RuleService.find('ZZ', 'TST', 'billing.rate', '{"payer":"other"}', null).valueJson);
    }

    @IsTest
    static void keepsFirstEffectiveWildcardInQueryOrder() {
        Date day = Date.newInstance(2027, 1, 1);
        RuleService.useRecords(new List<State_Program_Rule__mdt>{
            line('sample.rule', '"latest"', null, day, null, false),
            line('sample.rule', '"older"', null, day.addDays(-1), null, false)
        });
        System.assertEquals('"latest"', RuleService.find('ZZ', 'TST', 'sample.rule', null, day).valueJson);
    }

    @IsTest
    static void reportsPendingAndMissing() {
        RuleService.useRecords(new List<State_Program_Rule__mdt>{ line('evv', null, null, null, null, true) });
        RuleService.RuleResult pending = RuleService.find('ZZ', 'TST', 'evv', null, null);
        System.assert(pending.found);
        System.assert(pending.isPending);
        System.assertEquals(false, RuleService.find('ZZ', 'TST', 'nope', null, null).found);
    }

    @IsTest
    static void rawDoesNotExposePendingValues() {
        RuleService.useRecords(new List<State_Program_Rule__mdt>{
            line('evv', '"unapproved"', null, null, null, true),
            line('sample.rule', '"approved"', null, null, null, false)
        });
        System.assertEquals(null, RuleService.getRaw('ZZ', 'TST', 'evv'));
        System.assertEquals(null, RuleService.getRaw('ZZ', 'TST', 'missing'));
        System.assertEquals('"approved"', RuleService.getRaw('ZZ', 'TST', 'sample.rule'));
    }

    @IsTest
    static void invocableActionReturnsOneResultPerRequest() {
        RuleService.useRecords(new List<State_Program_Rule__mdt>{ line('evv', '"x"', null, null, null, false) });
        RuleService.RuleRequest q = new RuleService.RuleRequest();
        q.stateCode = 'ZZ';
        q.programCode = 'TST';
        q.rulePath = 'evv';
        List<RuleService.RuleResult> out = RuleService.getRules(new List<RuleService.RuleRequest>{ q });
        System.assertEquals(1, out.size());
        System.assertEquals('"x"', out[0].valueJson);
    }
}
