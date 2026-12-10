state PA "Pennsylvania" extends base.home_care

program PAS "Personal Assistance Services"
  caregiver.paid_relations = {parent, child, sibling, grandchild, other_relative}
      source doc("PA-program-rules")
  caregiver.excluded_roles = {legal_guardian, parent_of_minor_member}
      source doc("PA-PAS-manual")
  # One state, two EVV paths. The payer decides.
  evv = payer_split(ffs: Sandata, managed_care: HHAeXchange)
      source doc("PA-DHS-EVV")
  billing.unit = quarter_hour
  billing.rate[payer: medicaid_ffs]  = pending   owner finance
  billing.rate[payer: mco("Plan A")] = pending   owner finance   # contract rate
  billing.caregiver_share >= 60%
      source doc("PA-PAS-manual")
