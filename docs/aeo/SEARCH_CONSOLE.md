# Google Search Console

Open Traffic & conversions for the selected website. Connect Google as a team owner or manager. Allow read-only Search Console access and use Refresh from Google. Select Web text, Web multimodal or Discover and a 7 or 28 day window ending on a Pacific date. Repeating a refresh replaces that search type’s snapshot. The evidence export includes the latest saved report for each type. The connected editor can enable automatic daily sync. The daily and manual reports remain separate.

AEO chooses an exact HTTPS root property first, then the exact domain property. The page filter restricts both to the declared HTTPS host. Parent domains, arbitrary subfolders and social profiles are outside this connector. Google may filter low-volume rows. The chart shows finalized days since May 18, 2026. Compare complete periods only. CTR uses total clicks divided by total impressions. The top 25 page rows are a separate breakdown. They do not establish total traffic, conversions, causality, prompt-level appearance, ranking or impression share.

For manual import, export an English generative AI daily chart in Search Console and unzip it. Select the matching website, search type, period and end date. Upload the CSV with Date (YYYY-MM-DD), Clicks and Impressions. CTR is optional and recomputed. Use integer counts, one row per day, up to the selected window and the previous window. The editor confirms the source. The report retains the upload label and has no page breakdown.

## Host configuration

1. Enable the Google Search Console API in AEO's dedicated Google Cloud project. Configure the OAuth consent screen and a Web application client. Register exactly `https://aeo.io/api/aeo/search-console/callback`. Request only `https://www.googleapis.com/auth/webmasters.readonly`. Qualify with approved test users before wider OAuth publication.
2. Store `AEO_GSC_CLIENT_ID` and `AEO_GSC_CLIENT_SECRET` in the protected origin environment alongside the existing application key. Use both production Compose files and recreate only the app. Empty credentials keep the manual import available. Never put OAuth values in browser configuration, logs, source control, reports or release records.
3. Apply additive migration 009 with the application. The one-time PKCE exchange checks the current session and membership. The refresh credential is encrypted and bound to the editor membership, team, site, hostname and property. Removing the editor membership drops its connection. Changing APP_SECRET requires reconnecting. Other team members can read the saved reports. Editors can replace the connection or clear all Search Console reports for a site. Disconnect deletes local grants and reports. Revoke the app separately at [Google Account](https://myaccount.google.com/connections) to end Google-side authorization.
4. Confirm consent, property selection, refresh and export against a consenting owner's Google report using the same dates, host filter and type. A test fixture does not qualify live data. For rollback restore the prior Compose and app image, retaining additive migrations.

[Google Search Analytics query reference](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) · [Search Console API release](https://developers.google.com/search/blog/2026/12/search-console-api-ai-platforms)


## Daily reports

The editor who connected Google opts in under Traffic & conversions. This creates a site-specific, revocable background session with the editor’s current password fingerprint. The worker checks team membership, role, property binding, account, grant revision and schedule before reading each surface and again before publishing. Pausing cancels the schedule, reconnecting requires a new opt-in, and disconnecting clears all Search Console data for that site. Browser sign-out does not stop an opted-in job. Removing the editor or changing credentials invalidates their scheduled authorization.

Install both aeo-gsc-daily units from deploy/aeo/systemd on the existing origin. Enable the timer for 06:15 UTC. Use the production Compose pair and the image’s dist/aeo-gsc-daily.mjs --status to check due counts. Start the service for initial collection after opt-in. One claim per UTC day prevents duplicate collection. A missed timer runs on boot. Quota, invalid grants, partial data and interrupted runs are visible in the workspace. No access token is logged. Inspect via systemctl status and journalctl -u aeo-gsc-daily.service.

Google API daily history retains the latest 480 reported dates per site and search type, starting no earlier than May 18, 2026. A scheduled report ends on the last finalized date returned, with a 28-day comparison and separate page breakdowns. CSV data never enters Google history. The URL Inspection API reflects Google’s last stored crawl. It cannot confirm a subsequent live change or request a recrawl. AEO's advice uses complete comparable periods. Declines from a small base are labeled. The click-through heuristic flags at least 100 impressions and zero clicks or less than half the prior site CTR where the prior period has at least 100 impressions. This threshold is a product heuristic, not an industry benchmark.

[Google URL Inspection API](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect)
