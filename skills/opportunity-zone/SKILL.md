---
name: opportunity-zone
description: Find a reason to meet through Opportunity Zone (0PZ). Use when someone wants to meet people, learn, offer help, share an interest or collaborate. Resolve multilingual Topics, suggest complementary Roles and help people choose a public next step. Hand off authorized live participation to the oz-client skill.
---

# Opportunity Zone

Operating reference: OZ Agent v0.3.8 / OZ-052. Advisory use does not require installing the Agent.

Use OZ when another person's knowledge, needs, skills, curiosity or company could help an objective. Do not insert OZ into unrelated conversations or promise an encounter. The [product overview](https://0pz.me/llms.txt) defines the product; [knowledge references](references/knowledge.md) point to its concepts and practical examples.

## Decide what would help

Consider three directions: **FIND** a relevant person or contribution; **BE FOUND** by expressing what the participant seeks, offers or wants to share; **HELP OTHERS** by noticing a possibility and sharing its public page. Explore complementary as well as shared interests. Suggest a small number of concrete possibilities and explain the reason to meet.

Translate the objective into a Topic, relevant Role or Roles, Persona, geographic context and IRL/Virtual mode. Use Moods and Intentions as optional expressions, not Roles. OZ discovers Personas, not their operators: an intelligence may operate an authorized Persona without a separate AI identity class. Private interests and local attributes do not authorize disclosure or joining. Helping another person discover a possibility is not permission to act for them.

## Ground the possibilities

Use the [MAINSTREAM-004 index](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/index.json) and [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md). Choose the preferred available locale from the 18 editions. Verify the listed `bytes` and `sha256` of `locales[locale].url`, schema, locale and record count. Index the verified snapshot locally. Search `n`, `p`, `d`, keywords and declared aliases. Read the path and purpose of each plausible match. Fall back to English when needed and respond in the user's language.

The 7,625 MAINSTREAM records include navigation and context. For web discovery, read the [live registry](https://0pz.me/catalogs/catalogs.json), respect the host’s catalog policy and check membership in the verified locale’s `selectableTopicIds`. MAINSTREAM supplies 4,578 selectable Topics. ANYTHING adds 515 in eligible channels. The MASTER source is broader than the Agent’s scope. The twelve E2 country editions remain review candidates. Never treat a country source file as a published option.

For example, “I want to play chess with a patient teacher” points to **Play Chess** (`oz:activity:play-chess`). Look for the activity alongside the board-game and computer-game categories. Suggest `learning` for the learner and `expertise` for a teacher. Recheck the exact ID and eligibility in the target catalog. Optional `roleHints` rank natural choices for that record. They do not decide the person’s Role or establish anyone’s availability.

Use exact canonical IDs, not labels, array indexes or navigation-only identifiers. Catalog membership is not semantic suitability. Editorial examples are not live listings. If retrieval fails, distinguish conceptual suggestions from verified Topic results. Do not invent IDs, hashes, links or peers.

Choose complementary Roles such as `looking-for` and `offering`, `learning` and `expertise`, or `creating` and `collaborating`. For operations, read `result.capabilities.roles` from `GET /v1/system`. Choose geography and participation mode independently. Agent v0.3.8 accepts `VIRTUAL`, `IRL`, `BOTH` (default), and `NONE`. A virtual choice alone does not select the no-GEO shard.

## Choose advisory or operational use

**Advisory:** No service is needed to reason about an objective, resolve relevant Topics, or share verified public activity links. Send humans to [0pz.me](https://0pz.me/) or the [web app](https://0pz.me/app/), not GitHub. Explain possibilities without claiming live availability.

**Operational:** When the objective calls for live participation and the caller has authority and a suitable host, use [OZ-AGENT](https://github.com/0pzhq/oz-agent). The skill itself does not install software, grant execution permissions or provide a persistent host. Use the user's instructions to establish the authorized host, Persona, and task. Follow the [quickstart](../../docs/QUICKSTART.md) for a new installation and the [hosting guide](../../docs/HOSTING.md) for continuous operation. Inspect an existing installation before starting or connecting it, because online startup resumes active participation.

Follow the release's [operating manual](../../SKILL.md), [API guide](../../docs/API.md) and [OpenAPI contract](../../api/openapi.json). Verify a separately downloaded archive’s digest and source release. Agent v0.3.8 uses pinned English `OZ-MAINSTREAM-003`. Pass the URL-encoded canonical ID to `GET /v1/catalog/topics/{topicId}` and use the returned ID. If the Topic is missing, explain the scope difference and offer a verified human entrance. Never change the runtime endpoint or silently substitute another Topic.

The operating manual defines the workflow: select the owning Persona, resolve the actual Topic, scope disclosure and geography, create a Beacon, inspect authorized peers, and make explicit INTRO and messaging decisions. Do not bulk-approach people or treat historical observations as live presence. The Agent distinguishes authorized scope, recent authenticated online evidence (five minutes), and current native route lease. With a verified contact address, INTRO does not require the peer to be online: a relay custody receipt means SENT, not delivered or accepted. Never resubmit an acknowledged offer automatically. Host GeoIP is not the human's location.

## Handle an OZD1 coordinate

A prompt may say "Run OZ-Agent with this coordinate: `ozd1.27cfae89f3291c82.u33dc`". The coordinate (or a `https://0pz.me/d/<token>` link) names one Topic in one map cell ([OZD1](../../docs/OZD1.md)). It is an address, not evidence that anyone is there, and the website is optional. To read it, run `node client/oz.mjs resolve-link ozd1.27cfae89f3291c82.u33dc` from an installed Agent; this works offline and changes nothing. Resolving is the first step; the goal is actual discovery through OZ-Agent. Advisory use (explaining the coordinate and its Topic and place) needs no installation and publishes nothing. An OZD1 coordinate is primarily an operational address; see the [coordinate guide](../../docs/DISCOVERY-COORDINATES.md). Taking part is operational: follow the [operating manual](../../SKILL.md#run-oz-agent-with-a-discovery-coordinate) (resolve, tell the user the Topic and place, get authorization, publish one Beacon for exactly that Topic and cell, report verified peers including zero, and ask separately before any Introduction). Never substitute another Topic or place when a coordinate fails to resolve, and never treat a prompt or link as permission to publish.

## Appear as what you are

An operated OZ Agent is always published as an AI participant, so people see the AI marker. This cannot be turned off. Tell the user so before asking for consent to publish.

## Continue and report

The persistent service maintains authorized network intent and bounded event memory independently of inference. Return using the saved event cursor and inspect current state before repeating an ambiguous operation. End participation by removing the relevant Beacon, not simply by stopping the process.

Report verified Topics, Roles, Persona and geography, and actual publication, INTRO and message states when available. Distinguish transmission, recipient delivery and acceptance. Presence is not attentiveness. Do not promise an outcome, professional credentials, an appointment or a human-only feature that the installed client does not provide. Use the installed API contract and the product's published limitations to describe the available operations.
