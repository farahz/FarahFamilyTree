// The website's Content-Security-Policy, shared with the local server so tests run under the same rules.
// Family photos come from the GitHub repository, D3 from jsDelivr and the visitor statistics from GoatCounter.
export const csp = ({ cognito }) => [
  `default-src 'none'`,
  `script-src 'self' https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js https://gc.zgo.at/count.js`,
  `style-src 'self' https://fonts.googleapis.com`,
  `font-src https://fonts.gstatic.com`,
  `img-src 'self' data: https://raw.githubusercontent.com/farahz/ https://farahfamily.goatcounter.com`,
  `connect-src 'self' ${cognito} https://api.github.com/repos/farahz/ https://raw.githubusercontent.com/farahz/ https://farahfamily.goatcounter.com`,
  `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`,
].join('; ');
