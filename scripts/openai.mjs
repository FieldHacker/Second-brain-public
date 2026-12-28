// The OpenAI API for the PC's background jobs (unit study guides). The key comes from OPENAI_API_KEY or, on Windows,
// from Credential Manager, where the user saved it as the generic credential "PlotlineHotline/OPENAI_API_KEY". It is read
// only when there is work for the model, kept in memory, and never written to a file or a log.
import { execFileSync } from 'node:child_process';

export const KEY_TARGETS = ['PlotlineHotline/OPENAI_API_KEY', 'OPENAI_API_KEY', 'SecondBrain/OPENAI_API_KEY', 'OPENAI_API_KEY@PlotlineHotline', 'PlotlineHotline'];
export const looksLikeKey = s => /^sk-[A-Za-z0-9_-]{20,}$/.test(s);

// CredRead returns the stored bytes as they were saved: UTF-16 by cmdkey and PowerShell, UTF-8 by Node's keytar.
// PowerShell prints "target<TAB>base64" for each credential it finds, and the first one that holds a key wins.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
namespace SBKey {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL { public int Flags; public int Type; public IntPtr TargetName; public IntPtr Comment; public long LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes;
    public IntPtr TargetAlias; public IntPtr UserName; }
  public static class Cred {
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
    [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);
    public static string Read(string target) {
      IntPtr p;
      if (!CredRead(target, 1, 0, out p)) return null;
      try {
        CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
        byte[] b = new byte[c.CredentialBlobSize];
        if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, b, 0, c.CredentialBlobSize);
        return Convert.ToBase64String(b);
      } finally { CredFree(p); }
    }
  }
}
'@
foreach ($t in @(${KEY_TARGETS.map(t => `'${t}'`).join(', ')})) { $v = [SBKey.Cred]::Read($t); if ($v) { [Console]::Out.WriteLine($t + "\`t" + $v) } }
`;

export function keyFromCredentialOutput(out) {
  for (const line of String(out || '').split(/\r?\n/)) {
    const b64 = line.split('\t')[1];
    if (!b64) continue;
    const buf = Buffer.from(b64.trim(), 'base64');
    for (const s of [buf.toString('utf16le'), buf.toString('utf8')]) {
      const k = s.replace(/\0+$/, '').trim().replace(/^["']|["']$/g, '');
      if (looksLikeKey(k)) return k;
    }
  }
  return '';
}

// The key, or '' when there is none. `run` stands in for execFileSync in tests.
export function openaiKey({ env = process.env, platform = process.platform, run = execFileSync } = {}) {
  const fromEnv = String(env.OPENAI_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  if (platform !== 'win32') return '';
  // Windows PowerShell must find its own modules (Add-Type), even when this was started from PowerShell 7
  const childEnv = { ...env }; delete childEnv.PSModulePath;
  try {
    return keyFromCredentialOutput(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { encoding: 'utf8', windowsHide: true, timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'], env: childEnv }));
  } catch { return ''; }
}

// Dollars per million tokens (input, cached input, output), for the monthly budget. A model not listed counts at a
// higher price, so the budget errs on the safe side.
export const PRICES = { 'gpt-5.4-mini': [0.75, 0.075, 4.5], 'gpt-5.4-nano': [0.2, 0.02, 1.25] };
const FALLBACK_PRICE = [2.5, 0.25, 15];
export function costOf(model, usage = {}) {
  const [inp, cached, out] = PRICES[model] || FALLBACK_PRICE;
  const hit = usage.prompt_tokens_details?.cached_tokens || 0;
  return ((usage.prompt_tokens || 0) - hit) * inp / 1e6 + hit * cached / 1e6 + (usage.completion_tokens || 0) * out / 1e6;
}

// One answer in the shape of `schema` (Structured Outputs). Returns { data, usage, cost }.
export async function askJson({ key, model, system, user, schema, name = 'answer', effort = 'low', maxTokens = 32_000, fetchImpl = fetch, timeoutMs = 360_000 }) {
  const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model, reasoning_effort: effort, max_completion_tokens: maxTokens,
      response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  if (!res.ok) {
    let why = ''; try { why = (await res.json()).error?.message || ''; } catch { /* not JSON */ }
    const what = res.status === 401 ? 'OpenAI refused the key' : res.status === 429 ? 'OpenAI says the rate limit or the credit is used up' : `OpenAI answered ${res.status}`;
    throw new Error(why ? `${what}: ${why.slice(0, 200)}` : what);
  }
  const body = await res.json(), choice = body.choices?.[0], cost = costOf(model, body.usage);
  // a failed answer was still paid for: the error carries its cost
  const fail = why => Object.assign(new Error(why), { cost });
  if (choice?.message?.refusal) throw fail(`the model refused: ${String(choice.message.refusal).slice(0, 200)}`);
  if (choice?.finish_reason === 'length') throw fail('the answer was cut off (too long)');
  let data; try { data = JSON.parse(choice?.message?.content || ''); } catch { throw fail('the answer was not JSON'); }
  return { data, usage: body.usage || {}, cost };
}
