# Agent search checks pilot

Owners and managers of enrolled websites can run approved questions and review
the first three passages from Cloudflare Search for Agents. Current members of
the site's workspace can read saved reports. The check sends the exact question
as a GET query to the verified hostname's public search endpoint. Approve every
question for that disclosure. Use expected facts with any required qualifiers,
canonical pages and explicit aliases for opaque indexed references, including
references ending in `.md`. AEO stores excerpts as text and opens no source
links during collection.

## Public signup

The homepage invitation links to the signup flow at https://aeo.io/#pilot. A team owner with a separate documentation site adds its exact hostname, opens Crawl access and confirms participation. The account must verify the TXT challenge before enrollment. Unverified applications use no seats. Admission is serialized for three concurrent places with a distinct user, workspace and hostname. The owner may withdraw and stop future collection. A waiting applicant can verify again when a seat is available. A previous withdrawal requires support review to rejoin.

The pilot uses the existing AEO_AGENT_SEARCH_ENABLED switch. Pausing collection or disabling an enrollment never deletes its saved evidence. Exclude the AEO property, operator fixtures, related properties and applicants without verified control from customer validation. Identity and domain checks alone do not prove independent organizations or a real customer outcome. Confirm each participant before counting them toward the pilot target.

## Operator setup and pause

Use an isolated deployment and database for staging. The existing
`staging.aeo.io` app origin also serves the production gateway. A pilot staging
candidate needs a private route to an independent app instance and database.
Follow the existing qualified-image, backup and restore steps in the
[deployment runbook](../../deploy/aeo/README.md).

The app defaults to paused. Set `AEO_AGENT_SEARCH_ENABLED=true` in the isolated
deployment and recreate its app container. For isolated operator fixtures, insert an exact
workspace/site/hostname enrollment with `enabled=true` in
`aeo_agent_search_enrollment`. Check the tuple against the active team, website
and `aeo_site_settings` before enrollment. The Add website flow never enrolls a
site. Ask the authorized docs owner to create and publish the exact TXT
challenge shown in Crawl access. The owner must retain the TXT record for
every collection request.

Each site has three lifetime runs in this pilot, with up to ten questions per
run. The installation reserves up to 300 question slots. Unavailable and
interrupted requests still count towards the allowance. Use the saved check to
resume any remaining questions. An ambiguous in-flight attempt becomes
interrupted and is never sent a second time for that run and position.

Set the enrollment's `enabled` to false for an immediate site pause. To pause
the installation, set `AEO_AGENT_SEARCH_ENABLED=false` and recreate its app
containers. Saved reports and manual reviews stay available in both cases.
Migration 007 is additive. On image rollback, retain the tables and use the
existing previous-image runbook. The reports return when the feature-capable
app is redeployed. Leave the public gateway, production origin and production
Cloudflare Search for Agents setting alone during staging qualification.

## Qualify a baseline and recheck

1. Enroll one authorized owner’s non-production documentation host with Search
   for Agents enabled. Verify the TXT record and run at least one approved
   question. Read back the saved baseline from a fresh session in the same
   workspace and confirm a second workspace is denied.
2. Review the top three. Check complete facts and qualifiers across approved
   sources. Use exact quotes for support, stale claims and contradictions.
   Record unresolved mappings and results that could not be judged.
3. Publish one documented correction. Record its page, baseline quote or
   absence from the top three, publication time and the evidence for index
   and cache freshness. Cloudflare’s index and retrieval cache have separate
   controls. Confirm both in the authorized account. [Cloudflare Search for
   Agents](https://developers.cloudflare.com/ai-search/how-to/search-for-agents/)
4. Run the saved questions again. Review the same facts. Confirm the paired
   excerpts, per-fact changes and freshness label on desktop and phone. A
   revised expectation or unverified refresh cannot establish a comparable
   improvement. Pause collection and read the saved pair again.

The local browser journey uses synthetic DNS and HTTPS responses with the
actual candidate app, workspace APIs and PostgreSQL. Label that evidence as
synthetic. Hosted pilot evidence concerns retrieval only. Keep it separate
from crawler traffic, consumer AI answers and conversions.

After staging passes, qualify three independent opted-in docs owners before
expanding the pilot. The product decision requires two corrections that hold
on recheck and at least one owner agreeing to another month at a quoted
price. Recurring monitoring and billing are outside this pilot.
