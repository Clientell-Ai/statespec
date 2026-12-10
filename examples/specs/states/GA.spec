state GA "Georgia" extends base.home_care

program SFC "Structured Family Caregiving"
  caregiver.paid_relations = {parent, child, sibling, grandchild, other_relative}
      source doc("GA-program-rules")
  caregiver.excluded_roles = {legal_guardian, parent_of_minor_member}
      source doc("GA-SFC-program-rules")

  # Live-in care sits outside EVV today. DCH has proposed adding it.
  evv = not_required(reason: live_in)
      source doc("GA-DCH-EVV-FAQ")   watch doc("GA-DCH-notice-2026-04") owner integrations

  billing.rate[payer: medicaid_ffs] = 110.39 per day   from 2026-01-01
      source doc("GA-SFC-rate-notice")
  billing.caregiver_share >= 60%
      source doc("GA-SFC-program-rules")
