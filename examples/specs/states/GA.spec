state GA "Georgia" extends base.home_care

program SFC "Structured Family Caregiving"
  caregiver.paid_relations = {parent, child, sibling, grandchild, other_relative}
      source doc("GA-program-rules")
  caregiver.excluded_roles = {legal_guardian, parent_of_minor_member}
      source doc("GA-SFC-program-rules")

  # New providers applying on or after the application date must comply at application.
  # The dates describe provider policy, not claims enforcement.
  evv = required(existing_and_change_of_ownership_by: "2027-09-01", new_applications_from: "2027-03-31") from 2026-09-01
      source doc("GA-DCH-EDWP-PSS-2026-10-01-1417.2.15.3")

  billing.rate[payer: medicaid_ffs] = 110.39 per day   from 2026-01-01
      source doc("GA-SFC-rate-notice")
  billing.caregiver_share >= 60%
      source doc("GA-SFC-program-rules")
