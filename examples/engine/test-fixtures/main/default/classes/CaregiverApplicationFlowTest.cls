@IsTest
private class CaregiverApplicationFlowTest {
    @IsTest
    static void bulkInsertUsesStateAndOnlyEffectiveRules() {
        // The scratch-org fixtures use synthetic state codes and a date transition in 2000.
        // XQ's current exemption supersedes its expired requirement. XZ is required:
        // its exemption expired and it has no current rule.
        List<Caregiver_Application__c> applications = new List<Caregiver_Application__c>();
        for (Integer i = 0; i < 201; i++) {
            Boolean exempt = Math.mod(i, 2) == 0;
            applications.add(new Caregiver_Application__c(
                State__c = exempt ? 'XQ' : 'XZ',
                Program__c = 'FLOW_QA',
                EVV_Required__c = exempt
            ));
        }

        Test.startTest();
        insert applications;
        Test.stopTest();

        Set<Id> ids = new Map<Id, Caregiver_Application__c>(applications).keySet();
        List<Caregiver_Application__c> saved = [
            SELECT State__c, EVV_Required__c FROM Caregiver_Application__c WHERE Id IN :ids
        ];
        System.assertEquals(201, saved.size());
        for (Caregiver_Application__c application : saved) {
            System.assertEquals(application.State__c == 'XZ', application.EVV_Required__c,
                'Unexpected EVV flag for synthetic state ' + application.State__c);
        }
    }
}
