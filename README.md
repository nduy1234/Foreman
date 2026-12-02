# Foreman

**The AI operating layer for construction, on Jira, Confluence, Rovo and Teamwork Graph.**
Built on Forge for Atlassian Codegeist 2026. Runs on Atlassian: no egress.

Foreman reviews plan sheets against building code, turns field evidence into verified inspection
reports, watches permits and inspections for risk, and proposes fixes that people approve.
It does all of this in Jira, in Rovo chat, or from any MCP client.

## Install

1. Open the [install link](https://developer.atlassian.com/console/install/53d4112c-bcbe-4a7e-ade7-a44df94a6995?signature=AYABeEyC7dCU5eczu0bAGe4ERHsAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBcLULgvCouhEq9My1pQSXfwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDG%2BjdGWeVkMu0tiCUQIBEIA7PkI0eQ9bzDT%2B9KEc8y%2FhDlDGCemvs9n84Yden0JlfPStxJVkQIrt5EtCSjWF2tJQYGmJIb19dwIYzSoAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFVu32YubeZPi0rq8U7oY3GAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMBpAlyWEcGXxIKpCNAgEQgDvfUiWi6P47g8R8DgcWUlc63oU50EQ5EAMFSANI0O%2FGSOR1pnvO%2FMUiSTV5ZsdtgNR4DPjWKa6IKu35awAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAeKTAAJ7dDaLaGobV9DL3Z8AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzrCrQVfnuxeyWjGZkCARCAO12GnwE%2B0%2B6n%2BEMpOnBUPyj7ZMMs%2B4Lzps1GfnK4gAIoZZNndgjcmHHR1spw%2FHOLnKtYIEHlAOBcvn0QAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKlHSkHqo47NUBWQEo6MGnf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADICw0anulD3dEpL7LjXij9ENRVaJZB30t53blX3uy%2BIzYFa84LseVRLheYkANUGEJvOy0kdMFm%2F6NVsic8WxkzxEs8%3D&product=jira&product=confluence) as a site admin of a site with **Jira and Confluence**, and approve the permissions.
2. In Jira, open any project (a brand-new site asks you to create one first) and open the **Foreman Command Center** tab in the project's tab bar (under **More** if hidden). Select **Allow access** if asked.
3. Select **Load demo project**. In about a minute you get project **FMD, "Riverside Commons"**, with seven planted problem scenarios (the monitor flags 8 problems).

## What it does

| Feature | Where | Built on |
|---|---|---|
| Plan-vs-code review with cited, verbatim findings (36 IBC/ADA/NFPA/ACI rules) | Issue panel → Code review, Rovo | Forge LLMs, Forge SQL |
| Field evidence → verified inspection report → sign-off → Confluence | Issue panel → Field evidence & report | Forge LLMs, Confluence REST |
| Workflow monitor: sequencing, stalled or expiring permits, RFIs, acknowledgements | Command Center, hourly and daily triggers | Scheduled triggers, Forge SQL |
| Risk score, heatmap, critical-path timeline, daily digest | Command Center | Custom UI |
| Approval queue: AI proposes, people approve, everything audited | Command Center, Rovo | Jira REST, audit log |
| Rovo agent, 6 actions, 3 skills, MCP server | Rovo chat, MCP clients | `rovo:agent`, `rovo:mcp` |
| Teamwork Graph context (people, decisions, specs, similar work), plus a city permit portal connector | Issue panel → Context, Command Center | Teamwork Graph API, `graph:connector` |

## Develop

```bash
npm install && npm --prefix static/ui install
npm run predeploy          # typecheck + 243 tests + UI build
npx forge deploy           # development
npx forge deploy -e production
npm --prefix static/ui run preview:mock   # UI harness on :5199 with fixtures (npx tsx scripts/ui-fixtures.ts first)
```

Layout: `src/` holds resolvers, actions, consumers, services and rules; `static/ui/` is the React
Custom UI; `skills/` holds the Rovo skills; `test/` holds the Vitest tests; `docs/` has the plan,
QA and Marketplace docs.

## Docs

- [Plan and risks](docs/PLAN.md)
- [Final QA checklist](docs/QA_CHECKLIST.md)
- Marketplace:
  - [listing](docs/marketplace/LISTING.md)
  - [screenshots](docs/marketplace/SCREENSHOTS.md)
  - [privacy & security](docs/marketplace/PRIVACY_SECURITY.md)
  - [data handling](docs/marketplace/DATA_HANDLING.md)
  - [Developer Console steps](docs/marketplace/DEVELOPER_CONSOLE_STEPS.md)
- Devpost:
  - [submission](docs/devpost/SUBMISSION.md)
  - [judge testing](docs/devpost/TESTING.md)
  - [video script](docs/devpost/VIDEO_SCRIPT.md)
