state AZ "Arizona" extends base.home_care

program ALTCS "ALTCS Attendant Care"
  caregiver.paid_relations = {parent, child, sibling, grandchild, other_relative}
      source doc("AZ-program-rules")
  caregiver.excluded_roles = {legal_guardian, parent_of_minor_member}
      source doc("AZ-ALTCS-manual")
  # Open model since 2025-10-01: the agency picks a vendor, AHCCCS is the aggregator.
  evv = open(aggregator: AHCCCS)
      source doc("AZ-AHCCCS-EVV-2")
  billing.unit = quarter_hour
  billing.rate[payer: medicaid_ffs] = pending owner finance                 # blocks deploy until set
  caregiver.training_hours = pending owner compliance                        # blocks deploy until set
  billing.caregiver_share >= 60%
      source doc("AZ-ALTCS-manual")
