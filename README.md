# Performer Quick Scrape

A [Stash](https://github.com/stashapp/stash) UI plugin that adds a button to the **Performer** page. It searches your configured stash-boxes (StashDB, ThePornDB, JAVStash, or any other stash-box) for the performer and lets you review and merge the scraped metadata before anything is saved.

Version: **0.4.0** (testing)

Based on the studio search in [studioTools](https://github.com/k6cc/stash-jav-tools), which does the same multi-source search for studios. The button icon, tooltip, button style, source selector and dialog look follow studioTools.

## How it works

1. Open a performer. The plugin adds a green icon button immediately to the left of the **Delete** button, using the same icon as studioTools. Its tooltip reads *Search StashDB/ThePornDB/JAVStash and update performer info*.
2. Click it. A search panel opens under the button, like the studioTools search panel. It has the performer's name prefilled and a row of source buttons: **All**, **StashDB**, **ThePornDB**, **JAVStash**, plus any other stash-box you configured. Providers that aren't configured are greyed out. Your choice is remembered. Edit the text if you like, then **Search**.
   - **All** searches every configured source at once (each source gets 8 seconds before it is marked as timed out) and shows the **single top match from each site**, with the site name as a badge. Sites with no result get a faint one-line status.
   - A **single site** shows only results whose **name exactly matches** the searched name (ignoring case and extra spaces), which can be more than one result.
3. Each result shows a thumbnail, name, birthdate, country, aliases and its stash ID. A result already linked to this performer by stash ID is marked *linked*. Click the result you want.
4. A **Performer Scrape Results** dialog opens, styled like the studioTools merge dialog, with three columns: **Field**, **Existing** (green) and **Merged** (blue). In each row, the check button next to a value chooses which one is applied. Editing a Merged value selects it automatically, so you can correct a scraped value before applying.
   - **Single-value fields** show the existing value and the scraped value (editable).
   - **Lists** (aliases, URLs) use the same list editor as studioTools: the merged list (existing plus new) with drag handles, delete buttons and an "Add..." row.
   - **Tags** show the merged set as pills. Remove one with the ×, clear all, or add any tag from the dropdown. Scraped tags that don't exist yet have a *create* checkbox.
   - **Image** shows the existing image and the scraped images; click a thumbnail to pick one.
   - **Stash ID** links the performer to the chosen stash-box entry.
5. Use the quick choices (**Fill empty only**, **Use all merged**, **Keep all existing**) or set each row yourself, then **Apply**. Nothing is written until then. The page reloads afterwards. **Back** returns to the search panel.

The default is *Fill empty only*: empty fields are filled, existing values are kept, lists are merged.

## Requirements

- A recent Stash release with plugin UI support.
- Stash-box endpoints configured in **Settings → Metadata Providers**, with their API keys. The plugin does not store or ask for keys. It asks Stash to do the search with the endpoints you already set up.
- Introspection must be enabled on the Stash GraphQL API (the default). The plugin uses it to adapt to the fields your Stash version has.

## Installation

Not published to a plugin source yet. Install manually:

1. Find your Stash config directory and its `plugins` folder (create it if needed). For Docker, this is inside the volume mounted as `/root/.stash` (or your configured config path).
2. Copy these three files into a folder such as `plugins/performerQuickScrape/`:
   - `performerQuickScrape.yml`
   - `performerQuickScrape.js`
   - `performerQuickScrape.css`
3. In Stash, go to **Settings → Plugins** and click **Reload Plugins**.
4. Hard-refresh the browser (Ctrl+Shift+R).

## Notes and limitations

- **The button is placed next to Stash's Delete button** (found with the same toolbar selector studioTools uses: `.details-edit button.delete`). It appears wherever that button is shown. If Stash changes that toolbar, the plugin falls back to looking for a button labelled Delete.
- **Applying reloads the page.** Unsaved edits in the performer form are lost, and the dialog warns about this.
- **Fields adapt to your Stash version.** Only fields that exist on the Performer type in your version are compared and written. A field a stash-box doesn't return is simply not shown.
- **Gender and circumcised values** are only used when they match Stash's allowed values.
- **Aliases** never include the performer's own name.
- **Images** are passed to Stash as URLs, and Stash downloads them when it saves.
- **The plugin guards against running twice.** Stash can re-run plugin scripts while it polls tasks, which would otherwise stack page observers.
- Each search runs through Stash, so it counts against the stash-box's rate limits.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No button | Reload plugins, hard-refresh, and make sure the performer page shows a Delete button. |
| "No stash-box endpoints are configured" | Add them under Settings → Metadata Providers. |
| A source shows an error | The message comes from Stash or the stash-box, for example an invalid API key or rate limit. |
| Fewer fields than expected | The result didn't contain them, or your Stash version doesn't have the field. |
| Nothing new to add | All values in the result already match the performer. |

## Changelog

- **0.4.0**: Rebuilt on the studioTools UI structure: the search is a popover panel under the button and the comparison is a merge-style overlay with the list editor and tag picker. "All" shows the single top match per site; a single site shows only exact name matches.
- **0.3.0**: Dialogs restyled to match studioTools (Existing / Merged grid with select buttons, info and warning boxes). Merged values can be edited before applying. The search shows only the top result per source.
- **0.2.0**: Icon, tooltip, button style and placement taken from studioTools. Source buttons (All / StashDB / ThePornDB / JAVStash / custom) with a per-source timeout and a remembered choice. Guard against the script running twice.
- **0.1.0**: Initial version.

## License

Released under the MIT License.

The button icon is the "download-cloud" icon from [Feather Icons](https://feathericons.com) (MIT), as used by studioTools.
