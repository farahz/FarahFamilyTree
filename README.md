# عائلة فرح – الناصرة · The Farah Family of Nazareth

Family website with an interactive family tree, built from two GEDCOM files (two switchable datasets):
`Farah Family 480.ged` (Arabic names, default) and `Farah-Family-799.ged` (English names).

**Live site:** https://tree.farahfamily.net

- **Everybody can view the tree; only invited editors can change it.** Editors add children, edit details and delete people
  after logging in. There is no sign-up. The first login asks for a password of their own, and a forgotten one is reset by email.
- Without AWS settings (for example on your own computer) the site is a **read-only demo** from `www/data/`
- **Show password**: the eye button in the sign-in form shows what was typed
- **Phone friendly**: one-row header and tree toolbar (icon buttons, pinch to zoom), the tree opens at a
  readable zoom with the root at the screen edge, and person details slide up as a bottom sheet
- **Photo slideshow** in the history section: every image uploaded to `assets/photos/` on GitHub is shown
  (listed through the public GitHub API, so no file list to maintain), with swipe, arrows and a full-screen view;
  a same-named `.txt` file adds a title and story shown under the photo in the full-screen view
- **Visitor statistics** with GoatCounter (no cookies): visits per page, countries, referrers and devices at
  https://farahfamily.goatcounter.com — local visits (localhost) are not counted

## How it works

- **Website:** plain HTML, CSS and JavaScript in `www/`, with no build step, in a private S3 bucket behind CloudFront.
- **API:** one Lambda function behind API Gateway, under `/api` on the same address. Reading is public; every change needs a login.
- **People:** a DynamoDB table that can be restored to any second of the last 35 days. A person with children can't be deleted.
- **Logins:** Amazon Cognito. Only the emails in `deploy.config.json` get one.
- **Photos:** read straight from `assets/photos/` in this GitHub repository, so adding one needs no deployment. The repository has to stay public.

| Path | Purpose |
|---|---|
| `www/index.html`, `www/js/home.js` | Home page: banner, about, statistics, origin line and main branches |
| `www/tree.html`, `www/js/tree.js` | Interactive tree: search, zoom/pan, details panel, add/edit/delete when signed in |
| `www/js/config.js` | The list of datasets (JSON file, name language) and where the photos are |
| `www/js/aws.js` | AWS settings; empty here, written by the deployment |
| `www/js/data.js` | Data loading, sign-in, search (Arabic-normalized), lineage helpers |
| `www/js/ui.js` | Header login/logout, login steps, toasts |
| `www/js/gallery.js` | Home page photo slideshow and full-screen viewer |
| `assets/photos/` | Family photos for the slideshow: upload images here on GitHub (see its README) |
| `server/` | The API: `api.ts` (requests), `store.ts` (database), `lambda.ts` (AWS entry point) |
| `infra/` | The AWS setup (CDK) and the site's security policy |
| `tools/import.mjs` | Puts people from a JSON file into the database |
| `tools/gedcom_to_data.py` | Makes the JSON file from a `.ged` file |

## Setup

Node.js 24 or newer and the AWS CLI are needed.

1. `npm install`
2. Copy `deploy.config.example.json` to `deploy.config.json` (it stays out of Git) and fill it in. `emailDomain` must be verified in
   Amazon SES in the same region (the Receipts app did that for `farahfamily.net`). `domain` and `certificateArn` can wait until the
   certificate (in `us-east-1`) is issued.
3. `npm run deploy`, then load the people: `AWS_PROFILE=receipts node tools/import.mjs 480 www/data/family.json --write`, and the same for `799`.

**Add an editor:** add their email to the end of `editors` and deploy; they get an email with a temporary password, valid for 30 days.
While the account is in the SES sandbox, their address must be confirmed in SES first. Without `domain` no logins are created.

## Deploy

```bash
npm test && npm run check
npx cdk diff --profile receipts     # nothing that holds data should be replaced or deleted
npm run deploy
```

## Run locally

```bash
npm start      # the read-only demo at http://127.0.0.1:8080
npm test       # API and browser tests (Microsoft Edge)
```

## Datasets (480 / 799)

A selector in the header switches between the datasets. The choice is remembered in the browser, and
links can force it with `?tree=480` or `?tree=799`. Each dataset is stored separately, so edits never mix.
To add another, add it to `datasets` in `www/js/config.js` and to `TREES` in `server/store.ts`, deploy, and import its people.

The 799 file has English names. In Arabic mode they are translated through the `AR_WORDS` table in
`www/js/i18n.js` (unknown words stay in English). To give a person a specific Arabic spelling, set the
"Name in Arabic" field in the edit form. The file also contains a few placeholder
people literally named "NAME"; they show as "بدون اسم" in Arabic.

## Arabic / English

Every page has a language button in the header (`English` / `عربي`). The choice is remembered in the
browser, and links can force it with `?lang=en` or `?lang=ar`. Interface text lives in `www/js/i18n.js`.

Names are shown in English through a built-in transliteration table (`NAME_WORDS` / `NAME_PHRASES`
in `www/js/i18n.js`). To give a person a specific English spelling, fill in "Name in English" in the
add/edit form; it overrides the automatic transliteration.

## Search tips

Type a name, or a name followed by father and grandfather names, to tell people apart:
`زهير أديب` finds زهير بن أديب. Spelling variants (أ/إ/ا, ة/ه, ى/ي) and diacritics are ignored.

## Updating from a new GEDCOM export

```bash
python tools/gedcom_to_data.py "Farah Family 480.ged"
python tools/gedcom_to_data.py Farah-Family-799.ged 799 --strip-surname Farah
```

These rewrite `www/data/family.json` and `www/data/family-799.json`. Then see what would be added to the live tree, and add it:

```bash
AWS_PROFILE=receipts node tools/import.mjs 480 www/data/family.json
AWS_PROFILE=receipts node tools/import.mjs 480 www/data/family.json --write
```

Only new ids are added; people already in the live tree keep their details, unless you add `--update`. Compare the ids first:
people added on the site get the next free numbers, which a new GEDCOM file may use for somebody else.
