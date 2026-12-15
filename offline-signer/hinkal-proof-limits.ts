// Fixed view/witness-only computation budget, including pairings. Spending
// keys have exited before this process starts. This is never a key-approval,
// provider-lock or transaction-expiry extension; those deadlines still apply.
export const PRIVATE_PROOF_COMPUTATION_BUDGET=Object.freeze({timeoutMs:240000,cpuSeconds:220});
