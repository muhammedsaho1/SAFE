# Public Suffix List submission for safe.gm

Getting `safe.gm` on the Public Suffix List (PSL) makes browsers, Google Safe Browsing and certificate authorities treat every `name.safe.gm` as its own separate site, like `github.io` or `netlify.app`. One bad customer page then can't get the whole of safe.gm flagged, and customer sites can't touch each other's cookies.

## When to submit

The PSL maintainers say small projects "serving no more than thousands of users are quite likely to be declined", and a declined request slows down the next one. **Submit once safe.gm has real, steady usage** (aim for a few thousand names or visitors). Until then, safe.gm is already protected by:
- the `__Host-` session cookie, which no customer name can plant or overwrite (tested)
- the Worker never forwarding safe.gm cookies to customer sites (tested)
- blocked look-alike names, abuse reports and suspensions

## Before you submit (checklist)

- [ ] `safe.gm` has **at least 2 years** of registration left. Renew at your .gm registrar first if needed.
- [ ] You'll keep it renewed with more than 1 year left at all times (entries below 1 year can be removed automatically).
- [ ] `hello@safe.gm` receives email (Cloudflare → Email → Email Routing → forward to your inbox).
- [ ] The site shows Terms and an abuse report form (done: `/terms`, `/app#report`).

## Steps

1. Fork https://github.com/publicsuffix/list
2. Edit `public_suffix_list.dat`. Inside the `===BEGIN PRIVATE DOMAINS===` section, add this block **in alphabetical order by company name** (find where "safe.gm" falls among entries starting with "S"). Never add it at the end of the file.

```
// safe.gm : https://safe.gm/
// Submitted by YOUR NAME <hello@safe.gm>
safe.gm
```

3. Open the pull request using the description below. Copy its number, e.g. `https://github.com/publicsuffix/list/pull/2500`.
4. In Cloudflare DNS for safe.gm, add the validation record and **keep it forever**:
   - Type: `TXT`
   - Name: `_psl`
   - Content: `https://github.com/publicsuffix/list/pull/YOUR-PR-NUMBER`
   - Proxy: DNS only
5. Check it's live:
```bash
nslookup -type=TXT _psl.safe.gm
```
6. Wait for review and answer questions on the PR promptly.

## Pull request description (copy and fill in)

```
### Organization
safe.gm (https://safe.gm/) provides short web addresses under safe.gm.
Customers register names like alice.safe.gm and point them to a simple page,
a redirect, or their own website or server (with their own DNS records).

### Reason for PSL inclusion
Each name under safe.gm is controlled by a different, unrelated customer.
Browsers and other PSL consumers should treat alice.safe.gm and bob.safe.gm
as separate sites so that:
- one customer cannot set or read cookies for another customer's site,
- reputation systems (e.g. Safe Browsing) judge each customer site on its own,
- each customer site is isolated from safe.gm itself.

Number of users: [X] registered names / [Y] monthly visitors as of [date].

### Domains
1 suffix requested: safe.gm (public, general-purpose service, not internal use).
No wildcard (*) or exception (!) rules are needed.

Examples:
- alice.safe.gm   -> registrable domain alice.safe.gm (customer site)
- blog.alice.safe.gm -> registrable domain alice.safe.gm (same customer)
- safe.gm         -> public suffix (our own site lives on safe.gm itself and uses host-only __Host- cookies)

### Registration term
safe.gm has more than 2 years of registration remaining at the time of this
submission (expires [DATE]). We commit to keeping the registration in good
standing with more than 1 year remaining at all times.

### DNS verification
_psl.safe.gm TXT "https://github.com/publicsuffix/list/pull/[PR NUMBER]"

### Abuse handling
Names imitating banks, payment services and brands are blocked at registration.
Anyone can report a page at https://safe.gm/app#report and we suspend abusive
names. Terms: https://safe.gm/terms

### Validation
- [x] Sorted alphabetically by organization name in the PRIVATE section
- [x] Entry has the organization header and "Submitted by" line
- [x] _psl TXT record is in place
```

Sources: https://github.com/publicsuffix/list/wiki/Guidelines and https://publicsuffix.org/submit/
