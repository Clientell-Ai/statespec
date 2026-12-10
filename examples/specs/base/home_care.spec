spec base.home_care version 4

# Types: the only values a state file may use
type Relation    = parent | child | spouse | sibling | grandchild | other_relative
type Role        = legal_guardian | parent_of_minor_member | representative_payee
type Vendor      = Sandata | HHAeXchange | Tellus | CareBridge | LaSRS
type Aggregator  = Sandata | HHAeXchange | AHCCCS | LaSRS
type EvvModel    = open(aggregator: Aggregator)
                 | state_vendor(vendor: Vendor, alternates_allowed: Bool)
                 | payer_split(ffs: Vendor, managed_care: Vendor)
                 | required(existing_and_change_of_ownership_by: Text, new_applications_from: Text)
                 | not_required(reason: live_in | daily_rate)
type BillUnit    = day | quarter_hour | visit
type Payer       = medicaid_ffs | medicaid_managed | mco(name: Text)
type CheckType   = none | state_registry | fbi_fingerprint | state_and_federal
type VisitMethod = gps | telephony | fixed_device | manual_entry
type HcpcsCode   = T1019 | S5125 | S5126 | S5130 | T2022
type Modifiers   = U1 | U2 | UA | UB | KX
type AssessmentTool = state_form | interrai | adl_checklist
type Document    = i9 | w4 | background_consent | training_certificate | cpr_card | service_agreement

# Rules: every program sets these, or takes the default
rule caregiver.paid_relations    : set<Relation>      owner compliance
rule caregiver.excluded_roles    : set<Role>          owner compliance
rule caregiver.training_hours    : Hours per year     owner compliance   default 20
rule caregiver.background        : CheckType          owner compliance   default state_registry
rule caregiver.min_age           : Int                owner compliance   default 18
rule caregiver.cpr_required      : Bool               owner compliance   default yes
rule caregiver.orientation_hours : Hours              owner compliance   default 8
rule caregiver.max_weekly_hours  : Hours per week     owner compliance   default 40
rule supervision.rn_visit        : Every<Days>        owner clinical     default every 60 days
rule supervision.care_plan_review: Every<Days>        owner clinical     default every 180 days
rule evv                         : EvvModel dated     owner integrations
rule evv.grace_minutes           : Int                owner integrations default 10
rule evv.visit_methods           : set<VisitMethod>   owner integrations default {gps, telephony}
rule billing.unit                : BillUnit           owner finance      default day
rule billing.code                : HcpcsCode + Modifiers dated owner finance default T1019 + {}
rule billing.rate                : Money per billing.unit dated owner finance
                                   keyed by payer, tier
rule billing.caregiver_share     : Percent floor      owner finance
rule billing.claim_deadline_days : Int                owner finance      default 365
rule billing.overtime_multiplier : Decimal            owner finance      default 1.5
rule eligibility.assessment_tool : AssessmentTool     owner compliance   default adl_checklist
rule eligibility.reassess_months : Int                owner compliance   default 12
rule onboarding.documents        : set<Document>      owner operations   default {i9, w4, background_consent}
rule authorization.max_units_week: Int                owner finance      default 70
rule authorization.renewal_days  : Int                owner operations   default 30
