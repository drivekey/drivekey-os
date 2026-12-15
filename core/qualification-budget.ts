// Accounting only. This module never grants signing/submission permission and
// never issues an allowance or changes historic operation records. Named limits
// are arithmetic inputs; production obtains them only from authenticated commissioning.
import {
  z
} from 'zod';

import {
  sha256, toUtf8Bytes
} from 'ethers';

export const QUALIFICATION_LIMITS = Object.freeze({
  newGrossUsdMicros: '29970000', pilotReservedUsdMicros: '30000', routeGrossUsdMicros: '5000000', transactionFeeUsdMicros: '1000000', maximumSlippageBps: 100, maximumValuationAgeMs: 120000
});

/** Fixed owner-approved first-commissioning policy. This identifier alone is
 * not authority: no media, request, environment or ledger row can select it. */
export const ORIGINAL_FIRST_COMMISSION_LIMITS_POLICY = 'original-first-commission-105-15-5-v1' as const;
export const qualificationLimitsPolicySchema = z.literal(ORIGINAL_FIRST_COMMISSION_LIMITS_POLICY);
export type QualificationLimitsPolicy = z.infer<typeof qualificationLimitsPolicySchema>;
const FIRST_COMMISSION_LIMITS = Object.freeze({...QUALIFICATION_LIMITS,
  newGrossUsdMicros:'105000000',routeGrossUsdMicros:'15000000',transactionFeeUsdMicros:'5000000'});
export function qualificationLimits(policy?:QualificationLimitsPolicy){
  if(policy===undefined)return QUALIFICATION_LIMITS;
  qualificationLimitsPolicySchema.parse(policy);return FIRST_COMMISSION_LIMITS;
}

export const qualificationUint = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);

export const qualificationHash = z.string().regex(/^[0-9a-f]{64}$/);

export const qualificationId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);

export const qualificationProtocol = z.enum(['public-payment', 'uniswap', 'lifi', 'weth-conversion', 'hinkal-private', 'hinkal-public-deposit', 'cctp-direct']);

export const qualificationAction = z.enum(['payment', 'approve', 'revoke', 'swap', 'wrap', 'unwrap', 'deposit', 'private-payment', 'private-swap', 'withdraw', 'burn', 'receive', 'proof-authorization', 'nonce-bootstrap', 'nonce-invalidate']);

export const qualificationWalletScope = z.string().regex(/^wallet-(?:ethereum\/0x[0-9a-f]{40}|solana\/[1-9A-HJ-NP-Za-km-z]{32,44})$/);

const decimals = {
  ETH: 18, WETH: 18, SOL: 9, USDC: 6
} as const;

export const qualificationDebitSchema = z.object({
  asset: z.enum(['ETH', 'WETH', 'SOL', 'USDC']), category: z.enum(['input', 'network-fee', 'protocol-fee', 'rent']), units: qualificationUint, includedInInput: z.literal(true).optional()
}).strict().refine(value => !value.includedInInput || value.category === 'protocol-fee', 'Only a protocol fee may already be included in gross input.');

export type QualificationDebit = z.infer<typeof qualificationDebitSchema>;

export const qualificationArtifactsSchema = z.object({
  usbImageSHA256: qualificationHash, usbInputManifestSHA256: qualificationHash, usbRootfsSHA256: qualificationHash, clientSHA256: qualificationHash, sourceTreeSHA256: qualificationHash, fixedRuntimeSHA256: qualificationHash, policySHA256: qualificationHash
}).strict();

export type QualificationArtifacts = z.infer<typeof qualificationArtifactsSchema>;

export const qualificationStepPlanSchema = z.object({
  stepId: qualificationId, protocol: qualificationProtocol, action: qualificationAction, network: z.enum(['ethereum', 'solana']), walletScope: qualificationWalletScope, debits: z.array(qualificationDebitSchema).min(1).max(16), slippageBps: z.number().int().min(0).max(100), dependsOn: z.array(qualificationId).max(31), purpose: z.string().min(1).max(160)
}).strict();

export type QualificationStepPlan = z.infer<typeof qualificationStepPlanSchema>;

const zeroAllowanceSteps = {
  approvalStepId: qualificationId,
  spendStepId: qualificationId,
  cleanupStepId: qualificationId,
};
export const qualificationZeroAllowancePlanSchema = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('hinkal-usdc-finalized-zero-v1'),...zeroAllowanceSteps}).strict(),
  z.object({kind:z.literal('uniswap-finalized-zero-v1'),asset:z.enum(['WETH','USDC']),...zeroAllowanceSteps}).strict(),
  z.object({kind:z.literal('cctp-usdc-finalized-zero-v1'),...zeroAllowanceSteps}).strict(),
]);
export type QualificationZeroAllowancePlan = z.infer<typeof qualificationZeroAllowancePlanSchema>;

export const qualificationRoutePlanSchema = z.object({
  version: z.literal(1), kind: z.literal('original-usb-qualification-route'), routeId: qualificationId, sessionId: z.string().uuid(), legacySourceFingerprint: qualificationHash, artifacts: qualificationArtifactsSchema, steps: z.array(qualificationStepPlanSchema).min(1).max(32), completionStepIds: z.array(qualificationId).min(1).max(32), zeroAllowanceCleanup: qualificationZeroAllowancePlanSchema.optional(), stopOnUncertainty: z.literal(true), noAutomaticRetry: z.literal(true), noAdditionalFunding: z.literal(true)
}).strict();

export type QualificationRoutePlan = z.infer<typeof qualificationRoutePlanSchema>;

export const qualificationValuationSchema = z.object({
  version: z.literal(1), kind: z.literal('fixed-chainlink-qualification-valuation'), observedAtMs: z.number().int().safe().nonnegative(), expiresAtMs: z.number().int().safe().nonnegative(), ethUsdMicros: qualificationUint, usdcUsdMicros: qualificationUint, solUsdMicros: qualificationUint, sourceSHA256: qualificationHash, readerIdentities: z.tuple([z.string().min(1).max(256), z.string().min(1).max(256)]), consensusProofVerified: z.literal(false)
}).strict();

export type QualificationValuation = z.infer<typeof qualificationValuationSchema>;

export function qualificationCanonical(value: unknown): string {

  if(value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);

  if(typeof value === 'number') {
    if(!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value)) throw Error('Finite exact public JSON required.');
    return JSON.stringify(value);

  }
  if(Array.isArray(value)) {
    if(Object.keys(value).length !== value.length || Array.from({length:value.length},(_,i)=>Object.hasOwn(value,i)).some(present=>!present)) throw Error('Dense lossless public JSON arrays required.');
    return '[' + value.map(qualificationCanonical).join(',') + ']';
  }

  if(typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length) throw Error('Plain lossless public JSON required; undefined and executable values are refused.');

  return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => JSON.stringify(k) + ':' + qualificationCanonical(v)).join(',') + '}';

}
export const qualificationDigest = (value: unknown) => sha256(toUtf8Bytes(qualificationCanonical(value))).slice(2);

export function qualificationCost(units: string, priceUsdMicros: string, asset: QualificationDebit['asset']): bigint {
  const n = BigInt(qualificationUint.parse(units)), p = BigInt(qualificationUint.parse(priceUsdMicros)), d = 10n ** BigInt(decimals[asset]);
  if(p < 1n)
    throw Error('Positive trusted valuation required.');
  return (n * p + d - 1n) / d;

}
export function validateQualificationValuation(input: unknown, nowMs = Date.now()) {
  const v = qualificationValuationSchema.parse(input);
  if(!Number.isSafeInteger(nowMs) || v.observedAtMs > nowMs || nowMs >= v.expiresAtMs || v.expiresAtMs - v.observedAtMs < 1 || v.expiresAtMs - v.observedAtMs > QUALIFICATION_LIMITS.maximumValuationAgeMs || nowMs - v.observedAtMs > QUALIFICATION_LIMITS.maximumValuationAgeMs || [v.ethUsdMicros, v.usdcUsdMicros, v.solUsdMicros].some(p => BigInt(p) < 1n) || v.readerIdentities[0] === v.readerIdentities[1])
    throw Error('Fresh positive fixed-source paired valuation required.');
  return v;

}
export function quoteQualificationStep(input: unknown, valuation: unknown, nowMs = Date.now(), limitsPolicy?:QualificationLimitsPolicy) {

  const step = qualificationStepPlanSchema.parse(input), v = validateQualificationValuation(valuation, nowMs);

  let gross = 0n, fees = 0n;
  for (const asset of ['ETH','WETH','SOL','USDC']) {
    const inputs=step.debits.filter(d=>d.asset===asset&&d.category==='input').reduce((n,d)=>n+BigInt(d.units),0n), included=step.debits.filter(d=>d.asset===asset&&d.includedInInput).reduce((n,d)=>n+BigInt(d.units),0n);
    if (included>inputs) throw Error('Aggregate included protocol fees exceed the exact input.');
  }

  for(const debit of step.debits) {

    if(debit.category === 'network-fee' && debit.asset !== (step.network === 'ethereum' ? 'ETH' : 'SOL') || debit.category === 'rent' && (step.network !== 'solana' || debit.asset !== 'SOL'))
      throw Error('Network fee/rent must use exact native asset and chain.');

    if(debit.includedInInput && BigInt(debit.units) > step.debits.filter(d => d.category === 'input' && d.asset === debit.asset).reduce((n, d) => n + BigInt(d.units), 0n))
      throw Error('An included protocol fee must fit its exact asset input.');

    const price = debit.asset === 'USDC' ? v.usdcUsdMicros : debit.asset === 'SOL' ? v.solUsdMicros : v.ethUsdMicros, value = qualificationCost(debit.units, price, debit.asset);

    if(!debit.includedInInput)
      gross += value;

    if(debit.category === 'network-fee' || debit.category === 'protocol-fee')
      fees += value;

  }
  if(fees > BigInt(qualificationLimits(limitsPolicy).transactionFeeUsdMicros))
    throw Error('Original per-transaction network/protocol fee cap exceeded.');

  return {
    stepId: step.stepId, grossUsdMicros: gross.toString(), feeUsdMicros: fees.toString()
  };

}
export function validateQualificationRoutePlan(input: unknown) {

  const plan = qualificationRoutePlanSchema.parse(input), seen = new Set<string>();

  for(const step of plan.steps) {

    if(seen.has(step.stepId) || step.dependsOn.some(id => !seen.has(id)) || (step.network === 'ethereum') !== step.walletScope.startsWith('wallet-ethereum/'))
      throw Error('Unique ordered complete-route steps and exact wallet scopes required.');

    seen.add(step.stepId);

  }
  if(new Set(plan.completionStepIds).size !== plan.completionStepIds.length || plan.completionStepIds.some(id => !seen.has(id)))
    throw Error('Complete route terminal steps are missing.');

  if(plan.steps.some(step => step.action === 'burn') && !plan.steps.some(step => step.action === 'receive') || plan.steps.some(step => step.action === 'approve') && !plan.steps.some(step => step.action === 'revoke'))
    throw Error('Reserve destination completion and approval revocation before source signing.');
  const cleanup = plan.zeroAllowanceCleanup;
  if (cleanup?.kind==='hinkal-usdc-finalized-zero-v1') {
    const [approval, spend, revoke] = plan.steps;
    const principal = spend?.debits.filter(debit => debit.category === 'input') ?? [];
    if (plan.steps.length !== 3 || approval.stepId !== cleanup.approvalStepId || spend.stepId !== cleanup.spendStepId ||
      revoke.stepId !== cleanup.cleanupStepId || approval.action !== 'approve' || spend.action !== 'deposit' || revoke.action !== 'revoke' ||
      plan.steps.some(step => step.network !== 'ethereum' || step.protocol !== 'hinkal-public-deposit' || step.walletScope !== spend.walletScope ||
        step.debits.filter(debit => debit.category === 'network-fee' && debit.asset === 'ETH' && BigInt(debit.units) > 0n).length !== 1) ||
      approval.debits.length !== 1 || revoke.debits.length !== 1 || spend.debits.length !== 2 ||
      principal.length !== 1 || principal[0].asset !== 'USDC' || BigInt(principal[0].units) <= 0n ||
      approval.dependsOn.length !== 0 || spend.dependsOn.length !== 1 || spend.dependsOn[0] !== approval.stepId ||
      revoke.dependsOn.length !== 1 || revoke.dependsOn[0] !== spend.stepId || plan.completionStepIds.length !== 1 || plan.completionStepIds[0] !== revoke.stepId)
      throw Error('Only an exact Hinkal USDC grant, deposit and separately reserved terminal revoke can use finalized-zero cleanup.');
  }
  if(cleanup?.kind==='uniswap-finalized-zero-v1'){
    const weth=cleanup.asset==='WETH',i=weth?1:0;
    const approval=plan.steps[i],swap=plan.steps[i+1],revoke=plan.steps[i+2],conversion=plan.steps[weth?0:3];
    const inputs=swap?.debits.filter(d=>d.category==='input')??[],conversionInputs=conversion?.debits.filter(d=>d.category==='input')??[];
    const fee=(s:QualificationStepPlan)=>s.debits.filter(d=>d.category==='network-fee'&&d.asset==='ETH'&&BigInt(d.units)>0n).length===1;
    const deps=(s:QualificationStepPlan,ids:string[])=>s.dependsOn.length===ids.length&&ids.every(id=>s.dependsOn.includes(id));
    if(plan.steps.length!==4||approval.stepId!==cleanup.approvalStepId||swap.stepId!==cleanup.spendStepId||revoke.stepId!==cleanup.cleanupStepId||
      plan.steps.some(s=>s.network!=='ethereum'||s.walletScope!==swap.walletScope||!fee(s))||
      [approval,swap,revoke].some(s=>s.protocol!=='uniswap')||conversion.protocol!=='weth-conversion'||
      approval.action!=='approve'||swap.action!=='swap'||revoke.action!=='revoke'||conversion.action!==(weth?'wrap':'unwrap')||
      inputs.length!==1||inputs[0].asset!==cleanup.asset||BigInt(inputs[0].units)<=0n||approval.debits.length!==1||revoke.debits.length!==1||
      conversionInputs.length!==1||conversionInputs[0].asset!==(weth?'ETH':'WETH')||
      weth&&conversionInputs[0].units!==inputs[0].units||
      !deps(approval,weth?[conversion.stepId]:[])||!deps(swap,[approval.stepId])||!deps(revoke,[swap.stepId])||
      !deps(conversion,weth?[]:[swap.stepId,revoke.stepId])||plan.completionStepIds.length!==1||
      plan.completionStepIds[0]!==(weth?revoke.stepId:conversion.stepId))
      throw Error('Exact ordinary Uniswap conversion, grant, swap and separately reserved cleanup shape required.');
  }
  if(cleanup?.kind==='cctp-usdc-finalized-zero-v1'){
    const i=plan.steps.findIndex(step=>step.stepId===cleanup.approvalStepId);
    const approval=plan.steps[i],burn=plan.steps[i+1],revoke=plan.steps[i+2],receive=plan.steps[i+3];
    const nonce=plan.steps.slice(0,i),later=plan.steps.slice(i+4),terminal=later[0]??receive;
    const inputs=burn?.debits.filter(d=>d.category==='input')??[];
    const deps=(s:QualificationStepPlan,ids:string[])=>s.dependsOn.length===ids.length&&ids.every(id=>s.dependsOn.includes(id));
    if(i<0||i>1||!approval||!burn||!revoke||!receive||later.length>1||plan.steps.some(s=>s.protocol!=='cctp-direct')||
      approval.action!=='approve'||burn.action!=='burn'||burn.stepId!==cleanup.spendStepId||
      revoke.action!=='revoke'||revoke.stepId!==cleanup.cleanupStepId||receive.action!=='receive'||receive.network!=='solana'||
      [approval,burn,revoke].some(s=>s.network!=='ethereum'||s.walletScope!==burn.walletScope)||
      nonce.some(s=>s.action!=='nonce-bootstrap'||s.network!=='solana'||s.walletScope!==receive.walletScope||s.dependsOn.length)||
      later.some(s=>s.action!=='nonce-invalidate'||s.network!=='solana'||s.walletScope!==receive.walletScope||!deps(s,[receive.stepId]))||
      inputs.length!==1||inputs[0].asset!=='USDC'||BigInt(inputs[0].units)<=0n||
      [approval,revoke].some(s=>s.debits.length!==1||s.debits[0].category!=='network-fee'||s.debits[0].asset!=='ETH'||BigInt(s.debits[0].units)<=0n)||
      !deps(approval,nonce.map(s=>s.stepId))||!deps(burn,[...nonce.map(s=>s.stepId),approval.stepId])||
      !deps(revoke,[burn.stepId])||!deps(receive,[burn.stepId,revoke.stepId])||
      plan.completionStepIds.length!==1||plan.completionStepIds[0]!==terminal.stepId)
      throw Error('Only the exact forward CCTP grant, burn, reserved cleanup and real Solana receive can use this proof.');
  }

  return plan;

}
export function quoteQualificationRoute(input: unknown, valuation: unknown, nowMs = Date.now(), limitsPolicy?:QualificationLimitsPolicy) {
  const plan = validateQualificationRoutePlan(input), v = validateQualificationValuation(valuation, nowMs), steps = plan.steps.map(step => quoteQualificationStep(step, v, nowMs, limitsPolicy)), gross = steps.reduce((sum, step) => sum + BigInt(step.grossUsdMicros), 0n);
  if(gross < 1n || gross > BigInt(qualificationLimits(limitsPolicy).routeGrossUsdMicros))
    throw Error('Original complete-route gross cap exceeded.');
  return {
    plan, planSHA256: qualificationDigest(plan), valuation: v, steps, reservedUsdMicros: gross.toString()
  };

}
/** Affordability of the remaining reviewed matrix, before the first/new route.
 * This quote grants no signing authority and creates no separate allowance. */
export function quoteQualificationMatrix(inputs: readonly unknown[], valuation: unknown, originalLedger: unknown, nowMs = Date.now(), limitsPolicy?:QualificationLimitsPolicy) {

  if(!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 64) throw Error('Bounded complete remaining qualification matrix required.');

  const totals = qualificationHistoricalTotals(originalLedger, limitsPolicy), ledger = originalLedger as Record<string, any>;

  if(totals.activeOperations || totals.permissionsOutstanding) throw Error('Reconcile existing original operations/permissions before matrix admission.');

  const quotes = inputs.map(plan => quoteQualificationRoute(plan, valuation, nowMs, limitsPolicy)), ids = new Set<string>();

  for(const q of quotes) {

    if(ids.has(q.plan.routeId) || ledger.operations.some((op: any) => op.routeId === q.plan.routeId || op.usbQualification?.plan?.routeId === q.plan.routeId) || q.plan.sessionId !== ledger.sessionId || q.plan.legacySourceFingerprint !== ledger.sourceFingerprint || qualificationDigest(q.plan.artifacts) !== qualificationDigest(quotes[0].plan.artifacts)) throw Error('Matrix must bind unique unused routes, same original source and exact final artifacts.');

    ids.add(q.plan.routeId);

  }
  const gross = quotes.reduce((n, q) => n + BigInt(q.reservedUsdMicros), 0n);

  if(gross > BigInt(totals.remainingUsdMicros)) throw Error('Entire remaining qualification matrix exceeds the ORIGINAL remaining allowance.');

  return {
    matrixSHA256: qualificationDigest(quotes.map(q => q.plan)), ledgerCanonicalSHA256: qualificationDigest(originalLedger), originalRemainingUsdMicros: totals.remainingUsdMicros, totalWorstCaseUsdMicros: gross.toString(), quotes
  };

}
/** Reused outputs have no credit here: every later input is counted again. */
export function qualificationHistoricalTotals(input: unknown, limitsPolicy?:QualificationLimitsPolicy) {

  const effectiveLimits=qualificationLimits(limitsPolicy);

  if(!input || typeof input !== 'object' || Array.isArray(input))
    throw Error('Original ledger required.');

  const ledger = input as Record<string, any>;

  if(ledger.version !== 1 || ledger.ceilingNewUsdMicros !== QUALIFICATION_LIMITS.newGrossUsdMicros || ledger.pilotReservedUsdMicros !== QUALIFICATION_LIMITS.pilotReservedUsdMicros || !Array.isArray(ledger.operations) || ledger.operations.length > 10000 || ledger.permissions !== undefined && !Array.isArray(ledger.permissions))
    throw Error('Original ceiling, pilot and operation history required.');

  const activeStates = new Set(['reserved', 'signed', 'submitting', 'pending', 'uncertain', 'proof-reserved', 'proof-signed', 'chain-signing', 'bridge-destination-pending', 'relay-destination-pending', 'fixture-gate-consumed', 'usb-route-reserved', 'usb-route-signing', 'usb-route-pending', 'usb-route-held']);

  let settled = 0n, held = 0n, cancelled = 0;

  for(const op of ledger.operations) {

    if(!op || typeof op !== 'object' || Array.isArray(op) || typeof op.fingerprint !== 'string' || op.fingerprint.length < 1 || op.fingerprint.length > 128)
      throw Error('Unknown original operation record.');

    const recordedPolicy=op.usbQualification?.limitsPolicy;
    if(recordedPolicy!==undefined&&(qualificationLimitsPolicySchema.parse(recordedPolicy)!==limitsPolicy))
      throw Error('Recorded limits require the matching authenticated commissioning policy.');
    const maximum = BigInt(qualificationUint.parse(op.reservedUsdMicros));

    if(op.state === 'settled') {

      const actual = BigInt(qualificationUint.parse(op.actualUsdMicros));

      if(actual > maximum || typeof op.transactionHash !== 'string' || !op.transactionHash.length)
        throw Error('Unverified settled accounting.');

      settled += actual;

    }
    else if(op.state === 'cancelled-before-signing') {

      if(op.transactionHash || op.chainFingerprint || op.chainManifestHash || op.broadcastAttempts || op.actualUsdMicros !== undefined && op.actualUsdMicros !== '0')
        throw Error('Cancelled record has a possible financial signature/submission.');

      cancelled++;

    }
    else if(activeStates.has(op.state))
      held += maximum;

    else
      throw Error('Unknown original ledger state; preserve holds and reconcile.');

  }
  const used = settled + held;

  if(used > BigInt(effectiveLimits.newGrossUsdMicros))
    throw Error('Original aggregate ceiling already exceeded.');

  return {
    settledUsdMicros: settled.toString(), heldUsdMicros: held.toString(), usedUsdMicros: used.toString(), remainingUsdMicros: (BigInt(effectiveLimits.newGrossUsdMicros) - used).toString(), cancelledBeforeSigning: cancelled, activeOperations: ledger.operations.filter((op: any) => activeStates.has(op.state)).length, permissionsOutstanding: ledger.permissions?.length ?? 0
  };

}
