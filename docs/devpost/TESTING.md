# Testing instructions for judges

**Install link:** [Install Foreman](https://developer.atlassian.com/console/install/53d4112c-bcbe-4a7e-ade7-a44df94a6995?signature=AYABeEyC7dCU5eczu0bAGe4ERHsAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBcLULgvCouhEq9My1pQSXfwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDG%2BjdGWeVkMu0tiCUQIBEIA7PkI0eQ9bzDT%2B9KEc8y%2FhDlDGCemvs9n84Yden0JlfPStxJVkQIrt5EtCSjWF2tJQYGmJIb19dwIYzSoAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFVu32YubeZPi0rq8U7oY3GAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMBpAlyWEcGXxIKpCNAgEQgDvfUiWi6P47g8R8DgcWUlc63oU50EQ5EAMFSANI0O%2FGSOR1pnvO%2FMUiSTV5ZsdtgNR4DPjWKa6IKu35awAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAeKTAAJ7dDaLaGobV9DL3Z8AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzrCrQVfnuxeyWjGZkCARCAO12GnwE%2B0%2B6n%2BEMpOnBUPyj7ZMMs%2B4Lzps1GfnK4gAIoZZNndgjcmHHR1spw%2FHOLnKtYIEHlAOBcvn0QAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKlHSkHqo47NUBWQEo6MGnf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADICw0anulD3dEpL7LjXij9ENRVaJZB30t53blX3uy%2BIzYFa84LseVRLheYkANUGEJvOy0kdMFm%2F6NVsic8WxkzxEs8%3D&product=jira&product=confluence) (installs on Jira **and** Confluence)

**You need:**
- An Atlassian Cloud site where you are an admin. A free site is fine.
- **Jira and Confluence** on that site (the link installs Foreman on both; new free sites can add Confluence in one click).
- Rovo enabled (it's on by default on new sites).

**Time:** about 10 minutes. No configuration, API keys or sample files are needed.

## Step 1: Install and load the demo (about 2 min)

1. Open the install link, choose your site, and approve the permissions. Foreman installs on **Jira** and **Confluence**.
2. In Jira, open any project and open the **Foreman Command Center** tab in the project's tab bar (under **More** if hidden). A brand-new site first asks you to create a project; any template works. Select **Allow access** if asked.
3. Select **Load demo project**.

**Expected:** a progress checklist runs for about 60–90 s. When it finishes, project **FMD "Riverside Commons"** (a 5-storey mixed-use building) exists, containing:
- permits, inspections, RFIs, punch items and code findings;
- 6 Foreman fields;
- dependency links;
- plan sheets and field evidence.

If you reload during the seed, select **Resume loading demo project**.

## Step 2: Find the risks and approve a fix (about 3 min)

1. Select **Open FMD Command Center**, then **Run monitor**.
2. Open **Approval queue**, read the proposal for the framing inspection, and select **Approve**.

**Expected after the scan:**
- The **risk score** is above 0, and the **heatmap** is hottest at Level 2 and MEP.
- The **timeline** shows the critical path.
- **8 open problems** (verified on a fresh site: risk 58, 8 proposals waiting), covering the 7 planted scenarios:
  - framing inspection I5 booked before the slab inspection I4 passes;
  - MEP permit stuck in review for 12 days;
  - rebar inspection I2 marked Passed while its report contradicts S-101;
  - RFI unanswered for 9 days;
  - contractor hasn't acknowledged an assignment;
  - foundation permit expires in 14 days;
  - MEP rough-in and fire sprinkler inspections waiting on unapproved permits (two problems).

**Expected after approving:** the framing inspection is rescheduled in Jira and recorded under **Settings → Health check and recent activity**. A rejected proposal changes nothing.

## Step 3: Code review, verified report, Rovo and Teamwork Graph (about 5 min)

### Code review

Open the **Code Finding** for sheet A-201 in FMD (FMD-23 on a fresh site). Open the Foreman panel with the **Apps** button under the title → **Evidence & Code Review**, then the **Code review** tab. Run the review on **A-201**.

**Expected:** findings cite IBC sections and quote the sheet word for word, for example the 55 ft dead-end corridor against the 50 ft limit (IBC 1020.5).

### Verified report

Open the **rebar inspection** (FMD-6 on a fresh site), open the Foreman panel the same way, and go to **Field evidence & report** → **Generate verified report**.

**Expected:**
- Each checklist line has a verdict and links to its evidence.
- Bar size and spacing is flagged as a **conflict**: #4 @ 18 in. observed against #5 @ 12 in. on S-101.
- Sign off. If Confluence is installed, publish the report to the *Foreman Inspection Reports* space.

### Rovo

Open **Rovo chat**, choose the **Foreman** agent, and ask: *"What's blocking our framing inspection?"*, then *"Propose a fix."*

**Expected:** the answer names I4, I5 and the punch item that blocks the slab. The new proposal appears in the Approval queue and waits for a person to approve it.

### Teamwork Graph

On the framing inspection, open the **Context** tab and select **Add demo decisions and spec pages**.

**Expected:** **People involved**, **Who decided what** and **Relevant specs** fill in, and the briefing shown with the graph is more specific than the one without it.

## Optional

- **City permit portal connector** (needs an admin): go to *Apps → Connected apps → Foreman → Connections*, connect it, then select **Sync portal records now** in the Command Center. Portal records then appear in Teamwork Graph, linked to the permits.
- **MCP:** the same 6 tools are exposed as the *Foreman Construction* MCP server.

## Troubleshooting

| What you see | Fix |
|---|---|
| "Allow access" keeps appearing | Accept it; it's a one-time consent per user for asUser calls |
| "Confluence unavailable" | Install Foreman on Confluence too, or skip publishing |
| Rovo agent not listed | Enable Rovo in site admin, then wait a minute after install |
| A job shows "Temporary problem; retrying…" | Jira is rate limiting; the job retries on its own |
