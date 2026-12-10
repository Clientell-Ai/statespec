public with sharing class IN_EVV_Service {
    private static final Integer GRACE_MINUTES = 15;
    private static final String VENDOR = 'Sandata';

    public static Boolean isVisitValid(Datetime scheduled, Datetime actual) {
        Long diff = Math.abs(actual.getTime() - scheduled.getTime()) / 60000;
        return diff <= GRACE_MINUTES;
    }

    public static String vendorFor(String stateCode) {
        if (stateCode == 'IN') {
            return VENDOR;
        }
        return null;
    }
}
