// Site configuration.
// The AWS settings come from js/aws.js, which the deployment writes.
// Each dataset is one GEDCOM file with its own tree in the database and a JSON copy for the demo.
//   nameLang  language the `name` column is written in ('ar' or 'en')
//   altField  optional column holding the name in the other language (overrides auto-translation)
//   founder   name (in `name`) of the person the family is named after, used on the home page
window.FARAH_CONFIG = {
  defaultDataset: '480',
  // Home page slideshow: every image in this folder of the GitHub repo (listed through the GitHub API).
  photos: { repo: 'farahz/FarahFamilyTree', path: 'assets/photos' },
  datasets: [
    {
      key: '480', json: 'data/family.json',
      nameLang: 'ar', altField: 'name_en', founder: 'فرح',
      label: { ar: '480 فرداً', en: '480 people' },
    },
    {
      key: '799', json: 'data/family-799.json',
      nameLang: 'en', altField: 'name_ar', founder: 'Farah',
      label: { ar: '799 فرداً', en: '799 people' },
    },
  ],
};

// Active dataset: ?tree=799, then the last choice saved in this browser, then the default.
(function () {
  const cfg = window.FARAH_CONFIG;
  const known = (k) => cfg.datasets.some((d) => d.key === k);
  let key = new URLSearchParams(location.search).get('tree');
  if (!known(key)) {
    try { key = localStorage.getItem('farah-tree'); } catch (e) { key = null; }
  }
  if (!known(key)) key = cfg.defaultDataset;
  try { localStorage.setItem('farah-tree', key); } catch (e) { /* storage unavailable */ }
  window.FARAH_DATASET = cfg.datasets.find((d) => d.key === key);
})();
