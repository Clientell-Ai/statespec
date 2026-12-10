public with sharing class GA_EVV_Service {
    private static final Integer GRACE_MINUTES = 10;
    private static final String VENDOR = 'Tellus';

    public static Boolean isVisitValid(Datetime scheduled, Datetime actual) {
        Long diff = Math.abs(actual.getTime() - scheduled.getTime()) / 60000;
        return diff <= GRACE_MINUTES;
    }

    public static String vendorFor(String stateCode) {
        if (stateCode == 'GA') {
            return VENDOR;
        }
        return null;
    }
}
