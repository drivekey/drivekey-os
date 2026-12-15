// DriveKey R101 trial kit, command line: the online side of a Robinhood Chain transfer (ETH, WETH, USDG).
// It never holds a key. Every network call goes to a local RPC (a local fork of chain 4663).
import {readFileSync, writeFileSync, mkdirSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {RH_TRANSFER_FILES} from '../source/core/robinhood-transfer-protocol';
import {prepareRequest, submitSigned, fundWallet, tamperRequest, isLocal} from './rh-core';

function args() {
  const [command, ...rest] = process.argv.slice(2), options: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i]?.startsWith('--') || rest[i + 1] === undefined) throw Error('Options are --name value pairs.');
    options[rest[i].slice(2)] = rest[i + 1];
  }
  return {command, options};
}
const need = (options: Record<string, string>, name: string) => {if (!options[name]) throw Error('Missing --' + name); return options[name];};
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function prepare(o: Record<string, string>) {
  const out = need(o, 'out'), path = join(out, RH_TRANSFER_FILES.request);
  if (existsSync(path)) throw Error('A request already exists in that folder; use a new folder.');
  const {request, review} = await prepareRequest({rpcUrl: need(o, 'rpc'), wallet: json(need(o, 'wallet')), asset: need(o, 'asset'), to: need(o, 'to'), amount: need(o, 'amount')});
  mkdirSync(out, {recursive: true}); writeFileSync(path, JSON.stringify(request, null, 2) + '\n');
  print({prepared: path, review, rpcLocal: isLocal(o.rpc), signed: false, sent: false});
}
async function submit(o: Record<string, string>) {
  const result = await submitSigned({rpcUrl: need(o, 'rpc'), request: json(need(o, 'request')), wallet: json(need(o, 'wallet')), response: json(need(o, 'response'))});
  if (o.out) writeFileSync(o.out, JSON.stringify(result, null, 2) + '\n');
  print(result); if (!result.settled) process.exitCode = 1;
}
async function fund(o: Record<string, string>) {print(await fundWallet({rpcUrl: need(o, 'rpc'), wallet: json(need(o, 'wallet'))}));}
function tamper(o: Record<string, string>) {
  const kind = need(o, 'kind'), {request, onlineValidatorRefusal} = tamperRequest(json(need(o, 'request')), kind), out = need(o, 'out');
  mkdirSync(out, {recursive: true}); writeFileSync(join(out, RH_TRANSFER_FILES.request), JSON.stringify(request, null, 2) + '\n');
  print({tampered: kind, file: join(out, RH_TRANSFER_FILES.request), onlineValidatorRefusal});
}

const {command, options} = args();
const run = command === 'prepare' ? prepare(options) : command === 'submit' ? submit(options) : command === 'fund' ? fund(options) : command === 'tamper' ? Promise.resolve().then(() => tamper(options)) : Promise.reject(Error('Commands: prepare, submit, fund (local fork), tamper (test).'));
run.catch(error => {console.error('REFUSED: ' + String(error?.message ?? error).slice(0, 600)); process.exitCode = 2;});
