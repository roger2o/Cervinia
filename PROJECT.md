# Snow Day Manager (Cervinia project)

**A mobile-friendly web app for any ski resort worldwide -- combining real-time activity tracking (speed, distance, top speed) with turn-by-turn route planning matched to the skier's ability level.**

---

## 1. Business Purpose

Navigating an unfamiliar ski area is confusing and can lead to wasted time, wrong turns onto runs that are too difficult, or missed last lifts home. Meanwhile, skiers increasingly want to track their performance on the mountain -- how fast they went, how far they skied, and which pistes they covered.

This app solves both problems. It works at any ski resort in the world (nearly 4,000 areas with ski data) and serves two equally important roles:

1. **Activity tracker.** The default view records your ski day in real time via GPS -- showing live speed, total distance, skiing distance, and top speed (including which piste it was achieved on). At the end of the day, you can replay your route on the map.

2. **Route planner ("satnav for skiing").** Switch to the route planning mode to pick where you are and where you want to go, set your comfort level, and receive step-by-step directions: which lifts to ride, which runs to ski, and how long it will take. The directions are shown both as a list and highlighted on an interactive map.

Live weather data is available so skiers can plan their day accordingly.

---

## 2. Target Users

- **Visiting skiers** -- First-time or infrequent visitors who do not know the piste network and need reliable guidance to get from one part of the mountain to another.
- **Intermediate skiers** -- People who are comfortable on blue and red runs but want to avoid accidentally ending up on a black run while crossing between resorts.
- **Advanced skiers** -- Experienced skiers looking for the most direct or challenging route between two points.
- **Group leaders and instructors** -- Anyone planning routes for mixed-ability groups who needs to find a path that works for everyone.
- **Day-trippers** -- Skiers staying in one resort village who want to explore a neighbouring resort and need a plan to get there and back before lifts close.

---

## 3. Features

### Daily Activity Tracking (Primary Experience)
- The default view when opening the app -- always-on activity tracking is the core experience.
- Record your ski day via GPS with live stats: current speed, total distance, skiing distance (excluding lifts), and top speed.
- Identifies which piste your top speed was achieved on.
- Auto-detects whether you are on a lift or skiing a run (using altitude and speed).
- View your track on the map, colour-coded to distinguish skiing from lift rides.
- Replay your day as an animation at various speeds.
- Keeps the screen on while recording (phones stop giving web apps a location when the screen locks), with a warning if the phone refuses.
- Pocket mode: a black screen that keeps recording, saves power on most modern phones, and needs a press-and-hold to leave; warnings still show on it. It says in big letters not to turn the screen off, because that stops the recording.
- Ignores bad GPS readings, does not count GPS wobble while standing as distance, and uses the phone's own speed reading for top speed when it agrees with the track.
- Shows how many times tracking was interrupted (screen locked, app closed, signal lost); a deliberate Stop and Start does not count.
- Each day is saved compactly in the phone's database every 30 seconds and when the app is hidden; a failed save is shown, never ignored, and a day that cannot be read is kept aside rather than overwritten.
- Activity stats displayed in an expandable bottom panel with drag-to-resize.

### Route Planning
- Accessible via an Activity/Routes toggle in the header.
- Pick a start point and destination by tapping on the map or searching by name.
- Add multiple intermediate stops to create multi-leg routes.
- Reorder or remove stops easily.
- Set a difficulty preference (five levels from "Blue only" through to "Black/all runs") via a collapsible selector so the route avoids runs above your comfort level.
- Get step-by-step directions telling you exactly which lift to take and which run to ski, with estimated times for each step.
- See total distance, skiing distance, vertical drop, duration, and the hardest run on the route.
- Share a route with friends via WhatsApp, including a link that recreates the exact route when opened.

### Worldwide Ski Area Support
- Works at any ski resort in the world -- nearly 4,000 ski areas with piste and lift data, searchable.
- Search for any area by name; piste and lift data is fetched automatically and cached for offline use.
- No hardcoded resort data -- all areas load dynamically.
- Selected area is remembered across app restarts.

### Interactive Map
- Topographic base map with OpenSnowMap overlay showing pistes and lifts in standard colours.
- Calculated route highlighted as a bold overlay on the map.
- Tap any step in the directions to zoom the map to that segment.
- Station markers with names (unnamed stations hidden for a cleaner view).
- Adjustable label size setting for readability on the slopes.
- Full-screen zoomable map legend.
- GPS location tracking so you can see where you are on the mountain.

### Weather Forecast
- Current conditions (temperature, wind, weather type) for the selected ski area.
- Seven-day forecast with highs, lows, precipitation, snowfall, and wind.

### Run History and Season Summary
- Start on a planned route starts the normal recording and opens the Activity tab, with the route still on the map. Only recorded skiing goes into History.
- Every tracked (GPS) ski day is in History automatically, one entry per date however many Start/Stop sessions it had, newest first, clearly marked "Tracked day" or "Planned route". A tracked day shows area (when known), skiing km, total km, vertical drop, recorded time, top speed and runs.
- Deleting a tracked day deletes the real recording, after a clear confirmation. Today's day cannot be deleted while recording.
- Season summary showing ski days, runs, kilometres skied, vertical metres, time on the mountain, season top speed. On a date with a tracked day that has at least one run, planned routes are not added to the totals again (they still count for favourites and difficulty).
- Favourite routes and the difficulty breakdown come only from routes logged with the old Finished button, and are hidden when there are none.

### Offline Use
- Works fully offline after the initial load -- essential for ski slopes where mobile signal is poor.
- Route data (stations, lifts, runs) cached automatically on first visit to an area.
- Map tiles can be pre-downloaded over Wi-Fi for guaranteed offline map display.
- Offline indicator lets you know when you are using cached data.
- "Refresh App Data" button in the menu to clear stale cached data when needed.

### Installable App
- Can be installed to your phone's home screen (works like a native app on both iOS and Android).
- No app store required.
- Automatic update detection with prompt to reload when a new version is available.

---

## 4. UX Considerations

- **Mobile-first design.** The primary use case is a skier on the mountain using their phone, possibly wearing gloves. The interface uses large tap targets and simple gestures.
- **Responsive layout.** Fully usable on screens from 320px (small phones) up to 1440px (desktop), with a bottom-sheet panel on mobile and a side panel on desktop.
- **Activity tracking as the default.** The app opens straight into activity tracking mode -- no setup needed to start recording your ski day. Route planning is one tap away via the mode toggle.
- **Minimal steps to a route.** Two taps (start and end) plus one toggle (difficulty) is all that is needed to get directions. The default difficulty is set to "Red" (intermediate), which suits the majority of users.
- **Colour-coded clarity.** Runs use the universal skiing colour code (blue/red/black) throughout the app -- on the map, in the directions list, and in the difficulty selector -- so there is no ambiguity.
- **Offline reliability.** Skiers cannot rely on mobile signal at altitude. The app is built to cache everything needed so it works without any connection after the first load.
- **Drag-to-resize route panel.** The directions panel has three positions (collapsed, half, full) so users can balance map visibility with route detail.
- **Clear error handling.** If no route exists at the chosen difficulty, the app explains which leg failed and suggests trying a higher difficulty level.
- **Accessibility.** The target is WCAG 2.1 AA compliance for all interactive elements and text content.

---

## 5. Key Architecture Decisions

| Decision | Rationale |
|---|---|
| **All routing runs in the browser, not on a server.** | This means the app works fully offline -- critical for mountain use where connectivity is unreliable. It also eliminates server costs and latency. The trade-off is that the user's device does the computation, but the ski area graphs are small enough that this completes in under one second even on mid-range phones. |
| **Progressive Web App (PWA) rather than a native app.** | No app store submission or approval process. Users simply visit the website and can install it to their home screen. Works on both iOS and Android without maintaining two separate codebases. The trade-off is slightly less access to native device features, but GPS (the main one needed) works well in browsers. |
| **Map and route data sourced from OpenStreetMap.** | OpenStreetMap provides free, community-maintained ski area data that is generally accurate and up to date. This avoids licensing costs and enables support for about 4,000 ski areas worldwide. Since Dec 2026 the data comes via OpenSkiMap, which republishes OpenStreetMap's ski data daily. The trade-off is that data quality varies by area. |
| **One ski area cached at a time.** | To keep storage usage reasonable on mobile devices, only one area's data is stored at a time. Switching areas replaces the cached data. This is a reasonable trade-off since skiers typically visit one resort at a time. |
| **Ski data prepared monthly, route map built in the browser.** | Once a month a scheduled GitHub job downloads OpenSkiMap's worldwide export and saves one small file per ski area on our own site (median 4 KB, largest 1.3 MB). When a user selects an area, the app downloads that file and builds the routing graph in the browser, then caches it for offline use. Until Dec 2026 the app asked public OpenStreetMap servers at the moment of switching; those stopped serving browsers reliably, so the data is now self-hosted. No one has to do anything by hand. |
| **Static hosting on Netlify (no backend server).** | The app is entirely client-side with no backend. This means zero server maintenance, zero server costs, and simple deployment. External APIs (weather, map tiles) are called directly from the browser; ski data is served from our own site. |

---

## 6. Technology Stack

| Component | Technology | Why |
|---|---|---|
| **User interface** | React 19 | Widely used, large talent pool, strong community support. Reduces hiring and maintenance risk. |
| **Programming language** | TypeScript 5 | Catches errors before they reach users. Makes the codebase easier to maintain as it grows. |
| **Map display** | Leaflet with react-leaflet | Lightweight, mobile-optimised, and well-proven for interactive maps. Free and open-source. |
| **Map tiles** | OpenTopoMap (base, with place names) + ArcGIS (hillshade) + OpenSnowMap (piste overlay) | Provides clear topographic maps with ski-specific piste and lift detail. All are free and need no key. CARTO was dropped in October 2026 when it began requiring a key. |
| **Build and bundling** | Vite 7 | Fast development workflow and optimised production output. Industry-standard tool. |
| **Styling** | Tailwind CSS 4 | Enables rapid, consistent visual design without writing custom style sheets. |
| **Offline/PWA support** | vite-plugin-pwa + Workbox | Generates the service worker that enables offline use and home-screen installation. |
| **Local storage** | IndexedDB (via idb library) | Stores cached map data, route graphs, run history, and user preferences on the device. |
| **Routing algorithm** | Custom implementation (Dijkstra's algorithm) | Standard shortest-path algorithm adapted for skiing (accounts for difficulty, lift times, and closures). Runs entirely in the browser. |
| **Ski data source** | OpenStreetMap, via OpenSkiMap's daily export | Refreshed monthly by `.github/workflows/refresh-ski-data.yml` running `data-pipeline/build_area_files.py`; served as static files from `public/data/areas/`. |
| **Weather data** | Open-Meteo API | Free weather forecast service. No API key required. |
| **Hosting** | Netlify | Free tier covers current needs. Automatic deployments from the code repository. No server to manage. |
| **Testing** | Vitest + Testing Library | Unit and component testing to catch regressions. |
| **Data pipeline** | Python (monthly, GitHub Actions) + TypeScript (in-browser) | Python splits the worldwide export into per-area files; the browser builds the routing graph from the area's file. |

---

## 7. Security Considerations

- **No user accounts or login.** The app does not collect personal information, emails, or passwords. There is no authentication system.
- **All data stored locally on the user's device.** Run history, preferences, and cached map data are stored in the browser's local database (IndexedDB). Nothing is sent to a server.
- **No backend server.** There is no database or server that could be breached. The app is a static website.
- **Third-party API calls.** The app calls external services directly from the browser: OpenStreetMap/Overpass for elevation only (ski data is served from our own site since Dec 2026, so no mirror server learns which area is loaded), Open-Meteo (weather and elevation), OpenTopoMap/ArcGIS (base map tiles), and OpenSnowMap (piste overlay tiles). These calls do not include any user-identifying information.
- **HTTPS enforced.** The app is served over HTTPS via Netlify, ensuring data in transit is encrypted.
- **GPS data stays on device.** Location tracking data (daily activity) is stored only in the browser and never transmitted.
- **No API keys in the client.** The external services used do not require API keys, so there are no secrets exposed in the code.
- **Compliance.** Since no personal data is collected or stored on any server, GDPR and similar data-protection requirements are largely not applicable. GPS data is used only locally and only with the user's explicit permission.

---

## 8. Performance Requirements

| Metric | Target |
|---|---|
| **Route calculation speed** | Under 1 second on a mid-range smartphone (benchmarked on Pixel 7a, 95th percentile). |
| **Initial page load** | Fast -- static assets served from Netlify CDN. Subsequent visits load instantly from the service worker cache. |
| **Offline readiness** | Full route planning and map viewing after the first visit, provided the user has cached the selected area. |
| **Map tile storage** | 10-20 MB per ski area, stored on the device. |
| **Supported screen sizes** | 320px (small phone) to 1440px (desktop). |
| **Expected load** | This is a client-side app with no backend. There is no server load to manage. The only shared infrastructure is Netlify's CDN for serving static files, which scales automatically. |
| **Scalability** | All ski areas with data are already available. Piste and lift changes in OpenStreetMap reach the app with the monthly refresh. New resorts appear only if they are in the area list (see Deferred, 5 Dec 2026). |

---

## 9. Dependencies and Risks

### Third-Party Services
| Service | What It Provides | Risk If Unavailable |
|---|---|---|
| **OpenSkiMap (OpenStreetMap data)** | Ski run and lift data | Only the monthly refresh depends on it. If OpenSkiMap is down or sends an incomplete export, the refresh stops without changing anything and the app keeps serving last month's data. |
| **Open-Meteo** | Weather forecasts | Weather panel would show an error. All other features continue to work. No cost or API key dependency. |
| **OpenTopoMap / ArcGIS / OpenSnowMap** | Map tile images and piste overlay | If tile servers are unreachable and tiles are not pre-cached, the map background or piste overlay would be blank. Route planning and directions still work. |
| **Netlify** | Hosting and deployment | If Netlify has an outage, new users cannot access the app. Existing users with a cached version can continue using it offline. |

### Data Quality
- OpenStreetMap data is community-maintained and may contain errors (missing pistes, incorrect difficulty ratings, unnamed runs). Data quality varies by ski area -- well-known European resorts tend to be well-mapped, while smaller or newer areas may have gaps.
- The app filters out auto-generated or unnamed stations to keep the map clean, but this means some valid but poorly-labelled features may be hidden.

### Single Points of Failure
- **Netlify hosting.** The app is served from a single hosting provider. If Netlify were to discontinue service, migration to another static host would be straightforward but would require action.
- **OpenStreetMap.** The primary data source. If OSM data quality for a ski area degrades, there is no automatic fallback. The app relies entirely on the community-maintained data.

### Other Risks
- **Browser compatibility.** PWA support varies by browser and operating system. iOS Safari has historically lagged behind in PWA features (e.g., limited IndexedDB storage, no push notifications).
- **Data freshness.** Ski area data is refreshed monthly on our site and cached on the device when a user first selects an area. If the real-world ski area changes, the cached data becomes stale. Users can clear their cache via the "Refresh App Data" menu option to re-fetch.
- **Known dependency vulnerabilities, re-measured 2026-10-27.** 20 in total (1 critical, 13 high, 4 moderate, 2 low). **None reach the live app: the live-app count is 0.** All are in the build and test tools; the critical one is `vitest`. All 20 have a non-breaking fix, so a plain `npm audit fix` should clear them, followed by the test suite. Measured with `npm audit` right after a fresh install on the new laptop; the live-app figure is `npm audit --omit=dev`, which counts only what ships to users.

---

## 10. Current Status

### Working
- Worldwide ski area support -- nearly 4,000 areas searchable, data served from our own site and cached on the device.
- Activity tracking as the primary experience -- live speed, distance (total and skiing-only), top speed with piste identification.
- Route planning with multi-stop waypoints, accessible via Activity/Routes mode toggle.
- Difficulty-aware routing with five preference levels and collapsible difficulty selector.
- Interactive map with OpenSnowMap piste overlay, adjustable station labels, and route highlighting.
- Step-by-step directions panel with distance, vertical drop, and duration.
- GPS location tracking on the map.
- Animated replay of recorded ski days.
- Run history logging and season summary statistics.
- Weather forecast panel (current conditions and 7-day forecast).
- Route sharing via WhatsApp. The link downloads the ski area itself if the recipient has never loaded it (9 Dec 2026).
- Offline operation (cached route data and pre-downloadable map tiles).
- PWA installable to home screen; updates are picked up automatically and applied only when no recording is at risk.
- Deployed and hosted on Netlify.
- Mobile-optimised layout with compact controls and reliable GPS/legend display.
- Switching ski site recovers if the phone's browser closes its connection to storage (10 Dec 2026). Before, a tester switching to Val Thorens got "The database connection is closing", and every later switch failed until the app was closed. Now the app reopens the connection and tries once more, and a save that still fails leaves the previously saved area in place.

### Removed Since Earlier Versions
- **Piste and lift status display** -- removed because no universal, reliable data source exists that covers all ski areas worldwide. This was previously available only for the two originally-supported resorts.
- **Hardcoded ski area data** -- all areas now load dynamically; no pre-built area configurations remain.

### Known Limitations
- Route planning quality depends on the completeness of OpenStreetMap data for a given ski area. Well-mapped areas (e.g., major Alpine resorts) work well; less-mapped areas may have gaps in connectivity.
- Ski data is up to a month old (decision 5 Dec 2026: pistes and lifts rarely change). OpenSkiMap leaves out lifts that OpenStreetMap does not tag with a lift type (e.g. Plan Maison chairlift in Cervinia) and goods-only lifts.
- A shared route link can point at the wrong stops if the sender's copy of the area predates a monthly data refresh and the recipient's does not, because stop numbers are assigned when the area is built. Not seen in practice; noted 9 Dec 2026.
- The graph-building step when first selecting an area can take a few seconds on slower devices or large areas.

### Decisions, 23 October 2026
- **Map background moved from CARTO to OpenTopoMap.**
  - What: the CARTO background and label layers were replaced by one OpenTopoMap layer, faded slightly so pistes stay readable.
  - Why: CARTO began requiring a paid key and showed an "API key required" image; OpenTopoMap is free, has place names, and is what the offline download already saved, so offline maps now actually work.
  - Deferred: whether OpenTopoMap's usage policy allows the bulk offline download.
- **Ski data now falls back to public mirror servers.**
  - What: the app tries the main Overpass server and then three mirrors, remembers the one that answered, retries a busy server once, rejects partial replies, and gives up after 90 seconds.
  - Why: the main server began refusing browser requests, so switching area failed with "Failed to fetch".
  - Deferred: a small service on our own Netlify site, which would be more reliable; to do if area switching proves flaky.

### Decisions, 10 December 2026 (area switch error)
- **Project stays Stable** (Roger, 10 Dec 2026).
  - What: no new features. Only bug fixes, as testers or the owner report them.
  - Why: the app does what it is meant to. Work now comes from real-world use, such as a friend testing it in France.
  - Deferred: nothing. Status can return to In Work at any time.
- **Switching ski site recovers from a closed storage connection** (Roger: push it).
  - What: if the browser has closed the app's connection to the phone's storage, the app opens a fresh one and tries the save or read once more. A save that still fails leaves the previously saved area in place, instead of an empty offline cache. Live 10 Dec 2026, 11:18 IST.
  - Why: a tester switching to Val Thorens got "The database connection is closing", and every later switch would have failed until the app was closed. The large size of the Val Thorens area may be what made the browser close the connection. That is a guess, not confirmed.
  - Deferred: no test yet for the browser closing the connection on its own, as opposed to the app closing it. Holmes rated this nice-to-have.

### Decisions, 9 December 2026 (shared route links)
- **A shared route link loads its ski area by itself** (Roger: yes).
  - What: opening a WhatsApp route link on a phone that has never loaded that area now downloads it, the same way the area search does, with progress shown. If the phone already keeps a different area for offline use, the link first asks before replacing it, using the same question as the area search; saying no keeps the current area. Offline, it says to check the connection.
  - Why: the person receiving the link saw "No data for this area" unless they had already chosen that area in the menu, which matters for sharing routes with a friend before a trip.
  - Deferred: links can point at the wrong stops if the sender's and receiver's copies straddle a monthly data refresh (see Known Limitations). Not seen in practice.
- **The GitHub repository stays public** (Roger, 9 Dec 2026).

### Decisions, 8 December 2026 (Start on the Routes tab)
- **Start replaces Finished on a planned route** (Roger's design).
  - What: Start is the first button; it starts the same recording as the Activity tab and opens that tab, where Stop and Pocket mode are. While recording it says Recording and only opens the tab. Planned routes logged earlier stay in History and can be deleted.
  - Why: planning a route and setting off recorded nothing, and Finished logged planned figures rather than what was skied.
  - Consequence: skiing that is not recorded can no longer be logged, and Season Summary has no new data for favourite routes or difficulty, so those sections are hidden when empty.
  - Stop is ignored for 0.8 seconds after a tap on Start, because Stop appears in the same place and a double tap would end the recording.
  - Deferred: working out difficulty and favourite runs from the GPS recording.

### Decisions, 8 December 2026 (release)
- **Ski data, tracking and history changes released together** (Roger: "go live"), so a friend can try the normal app on a real ski day. The version before this release is commit `ad5737a`; going back to it would hide days recorded in the new version.
- **Updates no longer interrupt a recording** (made after the release above). The app registers its own updater and reloads onto a new version only when it is safe: not recording, nothing waiting to be saved or deleted, no day held only in memory, and today's saved day loaded. If it is not safe, the update waits and is applied once it is (for example after Stop, once that save has really succeeded). The first-ever install never reloads. A phone that is not reloaded still gets the new version at its next launch. Each open copy decides for itself, and where service workers do not exist nothing changes. "Refresh App Data" still reloads straight away, as before.
  - Limit: the phone's installed version at the time of this change still reloads on its own when the update that brings this fix arrives, with no checks. Only updates after that one are protected. So still release nothing during a ski trip, unless the owner's phone has already received this version.
  - Limit: if a save fails after Stop (storage full or refusing), the app warns, retries every 30 seconds and when it is hidden, and the update waits until the day is saved. Closing the app before then loses what was recorded since the last good save.
- Three storage problems found in the last review are fixed. (1) Deleting today and pressing Start before storage answers: new points now wait, as during loading, and are added to the old day if the delete is refused, or start the new day if it succeeds; Stop, hiding the app, Reset and midnight in that window are covered. (2) A Reset that storage refuses now tells the user, keeps the day, and keeps points recorded afterwards. (3) A retried older copy can no longer replace a newer saved one.
  - Limits that remain: while storage is still answering a delete or Reset (normally a fraction of a second), points are only in memory, so closing the app in that instant would lose them. If storage does not answer within 5 seconds, the app says so. These fixes are tested on a simulated phone store, not on a real phone.

### Decisions, 7 December 2026 (history from tracked days)
- Tracked days are the source of truth for History and Season Summary; nothing is copied into the planned-route history store.
- Each day has a small summary record (same key as the day, written in the same transaction), kept in a new `summaries` store of the `daily-activity` database (version 2; upgrade only adds the store). Days saved earlier get theirs built on first view; a day's own record is never altered while doing so.
- Vertical drop uses run stretches only, with altitude smoothed (15 s median) and an 8 m reversal threshold; runs merge stops under 2 minutes with no lift between and ignore runs under 20 s or 100 m. Constants live in `src/utils/daySummary.ts`.
- If an older open copy of the app (another tab or window) still holds the database, the upgrade to version 2 waits; the app says "Close other open copies of this app" and carries on by itself once that copy closes. Nothing is lost meanwhile, but saving and loading days are paused until then. This version's own connection closes itself when a later upgrade needs it.
- Known limits: (1) when the phone gives little or no altitude, the run count is about 10-30 % too high (Bugsy's simulated figures), because skiing and lifts are then harder to tell apart; vertical drop shows "–". (2) Fixed on 8 Dec 2026: if storage refuses to delete today's day, the old day is now restored together with any new recording.

### Decisions, 6 December 2026 (activity tracking)
- **Tracking made reliable for a full ski day, before the owner's trip.**
  - What: screen kept on while recording, pocket mode, bad-reading filters, smaller saves moved to the phone's database (old days migrated, nothing deleted), gaps handled, warnings for anything that could lose data.
  - Why: a home-screen web app gets no location when the screen locks, one bad reading could set a false top speed, and a full day could outgrow the old storage and stop saving silently.
  - Checked: on simulated ski days with realistic mountain GPS noise, top speed, total distance and skiing distance all came within about 4% of the truth. Not yet tested on a real phone or a real ski day.
  - Deferred: lowering GPS accuracy on lifts to save battery (owner decided against it); measuring real battery drain on a ski day.
  - Known limits: slow beginner skiing and flat paths from a standstill read low; a phone whose own speed reading runs high would show a high top speed.

### Decisions, 5 December 2026
- **Ski data is now prepared monthly and served from our own site.**
  - What: a scheduled GitHub job, on the 1st of each month, downloads OpenSkiMap's worldwide piste and lift export, builds one file per ski area, and commits it, which redeploys the site. The app loads the area's file instead of asking public data servers. Areas with no pistes or lifts are left out of the search list. Every area now has a unique id.
  - Why: switching area failed again ("Could not reach any map data server"). Checked on 5 Dec: the main OpenStreetMap server blocks browsers and also blocks Netlify's servers, so a relay on our site could not work; two of the three backup servers had their databases down and the third failed about half the time. OpenSkiMap's data matched the old source closely (Matterhorn: 443 of 445 pistes, same difficulty scale, identical shapes). Monthly is enough because new pistes and lifts are rare (Roger).
  - The monthly job (`.github/workflows/refresh-ski-data.yml`) was added on 8 Dec 2026, once the laptop's GitHub login was given permission to add scheduled jobs. It was started once by hand after release on 8 Dec 2026 and worked, publishing a small data update. It can be started by hand at any time from GitHub's Actions tab.
  - Deferred: whether to rebuild the ski area list itself from OpenSkiMap, which would add new resorts; live open/closed status remains out (no reliable worldwide source).

---

## 11. Open Questions

- **Piste/lift status -- is there a path to restoring it?** Live status was removed because no universal data source exists across all resorts. Are there per-resort APIs or data partnerships that could bring this back selectively for popular areas?
- **Is there any analytics or usage tracking?** The app does not collect any usage data. If understanding user behaviour or identifying popular areas is important, this would need to be added.
- **iOS PWA limitations.** Apple's Safari has storage limits for PWAs and does not support all PWA features. Has this been tested across a range of ski areas, and are there known issues with cache size?
- **Battery impact.** Always-on GPS with the screen kept on uses battery; pocket mode reduces the screen's share. How much does a full ski day actually use? To be measured on a real ski day (December 2026).
- **Multi-language support.** The app now works worldwide. Is there a plan to support languages beyond English in the interface?
- **Monetisation or cost model.** All current third-party services are free. If usage grows, what is the budget plan?
- **OpenStreetMap data quality feedback loop.** For less-mapped areas, routing quality can be poor. Is there a way to let users flag data issues or contribute corrections from within the app?
- **Activity data export.** Skiers may want to export their tracked days (e.g., GPX format) for use in other apps or for personal records. Is this planned?
- **UI consistency and colour palette.** The skiing colour coding (blue/red/black runs) is a fixed domain convention and stays as-is. The UI palette (buttons, panels, controls, stat cards) is separate and currently hardcoded per component. This is a gap against the shared `ui-consistency` skill. Consolidate the UI palette to a shared file (`src/lib/colors.ts`) with mobile-optimised contrast for outdoor daylight readability — this matters more on Cervinia than on the desktop-first projects because users view the app in bright sunlight with gloves on. Best addressed opportunistically.
- **Map data server reliability (added 23 Oct 2026). Resolved 5 Dec 2026** by self-hosting the ski data, see the decision of that date.
- **Offline map download (added 23 Oct 2026).** Downloads cover only zoom levels near the default view, so close-up detail can be blank offline. OpenTopoMap's usage policy on bulk downloading has not been checked.
