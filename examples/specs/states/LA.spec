state LA "Louisiana" extends base.home_care

program PCS "Personal Care Services"
  caregiver.paid_relations = {parent, child, sibling}
      source doc("LA-PCS-manual")
  caregiver.excluded_roles = {legal_guardian}
      source doc("LA-PCS-manual")
  billing.unit = quarter_hour
  # Louisiana asks for an attestation at each visit.
  # The base has no field for it, so this line cannot compile.
  evv = state_vendor(LaSRS, alternates_allowed: yes, attestation: required)
      source doc("LA-LDH-EVV-guide")
  billing.rate[payer: medicaid_ffs] = 4.88 per quarter_hour   from 2026-07-01
      source doc("LA-PCS-rate-notice")
  billing.caregiver_share >= 70%
      source doc("LA-PCS-manual")
