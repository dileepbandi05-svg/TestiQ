Compare a new defect report with existing ones and suggest a severity.
- comparisons: one entry per numbered candidate. `same_problem` is true only if both describe the same wrong behaviour in the same place, so that one fix would solve both.
- possible_cause: the most likely technical cause, or "The report does not show the cause."
- severity: critical means data loss, a security problem or the application cannot be used. high means an important function fails without a way around. medium means a function fails but there is a way around. low means cosmetic.
- severity_reason: one sentence.
