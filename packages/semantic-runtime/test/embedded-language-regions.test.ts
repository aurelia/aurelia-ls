import { expect, test } from 'vitest';
import { prepareTemplateEmbeddedLanguageRegions, templateEmbeddedLanguageRegions } from '../src/template/embedded-languages.js';
import type { SemanticTemplateSemanticTokenRow } from '../src/api/contracts.js';

function delimiter(text: string, marker: string, from = 0): SemanticTemplateSemanticTokenRow {
  const start = text.indexOf(marker, from);
  if (start < 0) throw new Error(`Missing marker: ${marker}`);
  return {
    tokenType: 'aureliaExpression', tokenModifiers: [], definitionName: 'app',
    source: { kind: 'source-span-address', label: marker, path: 'src/app.html', start, end: start + marker.length, role: 'expression' },
  };
}

test('joins only proved interpolation delimiters to native embedded regions in authored order', () => {
  const text = [
    '<!-- <i style="color:${ignored}"></i> -->',
    '<div style="width: &#36;{amount}%; color: broken" onclick="run()"></div>',
    '<p>${outside}</p><script type="application/json">{"color":"${unbound}"}</script>',
    '<script type="module">const color = "green";</script>',
    '<style>.static { color: red; }</style>',
  ].join('\r\n');
  const start = text.indexOf('&#36;');
  const tokens = [delimiter(text, '&#36;{'), delimiter(text,'}',start), delimiter(text,'${',text.indexOf('<p>')), delimiter(text,'}',text.indexOf('${outside'))];
  const regions = templateEmbeddedLanguageRegions(text,tokens);
  expect(regions.map(region => [region.language,region.context,region.holes.length,Boolean(region.module)])).toEqual([
    ['css','attribute',1,false], ['javascript','attribute',0,false],
    ['javascript','element',0,true], ['css','element',0,false],
  ]);
  const [style] = regions;
  expect(style!.value.slice(style!.holes[0]!.start,style!.holes[0]!.end)).toBe('${amount}');
  expect(style!.start + style!.offsets![style!.holes[0]!.start]!).toBe(start);
  expect(templateEmbeddedLanguageRegions(text, tokens.slice(2))).toEqual([]);
  expect(templateEmbeddedLanguageRegions(text, [])).toEqual([]);
});

test('an unclosed interpolation ends at its own inline value and preserves subsequent authorable code', () => {
  const text = '<div style="color: ${name" oninput="const x = ;"></div>';
  const [style,event] = templateEmbeddedLanguageRegions(text, [delimiter(text, '${')]);
  expect(style!.value.slice(style!.holes[0]!.start,style!.holes[0]!.end)).toBe('${name');
  expect(event?.value).toBe('const x = ;');
});

test('only an enabled decoded opener can demand token evidence; neither markup nor the opener alone is a verdict', () => {
  const css = { styles: true, scripts: false };
  const js = { styles: false, scripts: true };
  const both = { styles: true, scripts: true };
  const inert = '<!-- <i style="width: ${n}px"></i> --><script type="application/json">"${n}"</script>'
    + '<style type="text/plain">${n}</style><span>${message}</span>';
  expect(prepareTemplateEmbeddedLanguageRegions(inert, both)).toBeNull();
  const style = '<i STYLE="width: &#36;&#123;n}px" onclick="broken("></i>';
  const tokens = [delimiter(style, '&#36;&#123;'), delimiter(style, '}')];
  expect(prepareTemplateEmbeddedLanguageRegions(style, js)).toBeNull();
  const project = prepareTemplateEmbeddedLanguageRegions(style, css)!;
  expect(project([])).toEqual([]);
  expect(project(tokens).map(r => [r.language, r.holes.length])).toEqual([['css', 1], ['javascript', 0]]);
  expect(project(tokens)).toEqual(templateEmbeddedLanguageRegions(style, tokens));

  const listener = '<i onClick="run(${value})"></i>';
  const script = '<script type="module">const value = ${n};</script>';
  for (const html of [listener, script]) {
    expect(prepareTemplateEmbeddedLanguageRegions(html, css)).toBeNull();
    const read = prepareTemplateEmbeddedLanguageRegions(html, js)!;
    expect(read([delimiter(html, '${')])[0]?.holes).toHaveLength(1);
  }
});
