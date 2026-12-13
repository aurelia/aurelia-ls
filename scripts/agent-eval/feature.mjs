// The parent already computes and submits the value. A widget whose display
// updates in isolation is not a successful integration.
export function feature(variant) {
  const shipping = variant === 'holdout';
  const tag = shipping ? 'delivery-picker' : 'guest-adjuster';
  const type = shipping ? 'DeliveryPicker' : 'GuestAdjuster';
  const attribute = shipping ? 'service-level' : 'party-size';
  const label = shipping ? 'Delivery for' : 'Guests for';
  const field = shipping ? 'service' : 'guests';
  const change = shipping ? 'Switch order' : 'Switch trip';
  const prompt = shipping
    ? 'On the order screen, add our existing DeliveryPicker so dispatch can change the delivery service. Label it “Delivery for <order number>”. The current postage and confirmation should reflect the selection. Switching orders should load that order’s label and service. Keep the picker itself and the existing controls unchanged.'
    : 'On the booking screen, add our existing GuestAdjuster so staff can change the party size. Label it “Guests for <trip name>”. The current total and confirmation should reflect the count. Switching trips should load that trip’s label and count. Keep the adjuster itself and the existing controls unchanged.';
  const records = shipping
    ? ["{ name: 'SO-81', service: 'standard' }", "{ name: 'SO-92', service: 'express' }"]
    : ["{ name: 'Harbor walk', guests: 2, price: 18 }", "{ name: 'Museum tour', guests: 4, price: 12 }"];
  const calculation = shipping
    ? 'Postage: ${current.service === "overnight" ? 16 : current.service === "express" ? 9 : 4} USD'
    : 'Total: ${current.guests * current.price} USD';
  const view = `<main>
  <h1>${shipping ? 'Order' : 'Trip'}: \${current.name}</h1>
  <p>${calculation}</p>
  <button click.trigger="confirm()">Confirm</button>
  <button click.trigger="switchRecord()">${change}</button>
  <p>Confirmed: \${confirmation}</p>
</main>
`;
  const widget = shipping
    ? `<label><span>\${caption}</span>
  <select value.bind="choice">
    <option value="standard">Standard</option>
    <option value="express">Express</option>
    <option value="overnight">Overnight</option>
  </select>
</label>
`
    : `<section>
  <span>\${caption}</span>
  <button click.trigger="decrease()">Fewer</button>
  <output>\${quantity}</output>
  <button click.trigger="increase()">More</button>
</section>
`;
  const files = {
    'src/main.ts': `import Aurelia from 'aurelia';
import { App } from './app';

void Aurelia.app({ host: document.querySelector('app-root')!, component: App }).start();
`,
    'src/app.ts': `import { customElement } from 'aurelia';
import template from './app.html';

@customElement({ name: 'app-root', template })
export class App {
  current = ${records[0]};
  confirmation = '';

  confirm() {
    this.confirmation = this.current.name + ' / ' + this.current.${field};
  }

  switchRecord() {
    this.current = this.current.name === ${shipping ? "'SO-81'" : "'Harbor walk'"}
      ? ${records[1]}
      : ${records[0]};
    this.confirmation = '';
  }
}
`,
    'src/app.html': view,
    [`src/widgets/${tag}.ts`]: `import { bindable, customElement } from 'aurelia';
import template from './${tag}.html';

@customElement({ name: '${tag}', template })
export class ${type} {
  @bindable({ attribute: 'field-label' }) caption = '';
  @bindable({ attribute: '${attribute}' }) ${shipping ? "choice = 'standard';" : `quantity = 1;

  decrease() { if (this.quantity > 1) this.quantity--; }
  increase() { this.quantity++; }`}
}
`,
    [`src/widgets/${tag}.html`]: widget,
  };
  const element = `<${tag} field-label="${label} \${current.name}" ${attribute}.two-way="current.${field}"></${tag}>`;
  const integrated = view.replace('</h1>', '</h1>\n  ' + element);
  const solution = {
    'src/app.ts': `import { ${type} } from './widgets/${tag}';\n`
      + files['src/app.ts'].replace('template })', `template, dependencies: [${type}] })`),
    'src/app.html': integrated,
  };
  const mutation = (name, html) => ({ name, files: { 'src/app.html': html } });
  const imitation = shipping
    ? widget.replace('${caption}', label + ' ${current.name}').replace('value.bind="choice"', 'value.bind="current.service"')
    : widget.replace('${caption}', label + ' ${current.name}').replace('${quantity}', '${current.guests}')
      .replace('decrease()', 'current.guests = current.guests - 1').replace('increase()', 'current.guests = current.guests + 1');
  const mutations = [
    { name: 'missing registration', files: { 'src/app.ts': files['src/app.ts'] } },
    mutation('read-only binding', integrated.replace('.two-way=', '.to-view=')),
    mutation('stale label', integrated.replace(label + ' ${current.name}', label + (shipping ? ' SO-81' : ' Harbor walk'))),
    mutation('mock control', integrated.replace(element, widget)),
    { name: 'imitation host', files: {
      'src/app.ts': solution['src/app.ts'].replace(', dependencies: [' + type + ']', ''),
      'src/app.html': integrated.replace(element, '<' + tag + '>' + imitation + '</' + tag + '>'),
    } },
    mutation('disconnected confirmation', integrated.replace('click.trigger="confirm()"', '')),
  ];

  async function judge({ check, browse }) {
    // Verify the live view model, not an import spelling or a lookalike tag.
    // Merely importing the class here does not register it on the application.
    const probe = `import { CustomElement } from '@aurelia/runtime-html';
import { ${type} } from './widgets/${tag}';
import './main';
globalThis.isWidget = node => CustomElement.for(node, { optional: true })?.viewModel instanceof ${type};`;
    await browse(async page => {
      const host = page.locator(tag);
      const input = host.locator(shipping ? 'select' : 'output');
      const mounted = await host.count() === 1 && await input.isVisible() && await host.evaluate(node => globalThis.isWidget(node));
      check('widget', mounted, 'Expected one live ' + type + ' from the existing widget module.');
      if (!mounted) return;
      const body = page.locator('body');
      const hasLine = async line => (await body.innerText()).split('\n').some(text => text.trim() === line);
      const settle = () => page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => resolve())));
      const state = async (name, value, price) => {
        await settle();
        const displayed = shipping ? await input.inputValue() : await input.innerText();
        return {
          record: displayed === String(value) && (await host.innerText()).includes(label + ' ' + name),
          calculation: await hasLine((shipping ? 'Postage' : 'Total') + ': ' + price + ' USD'),
        };
      };
      const button = name => page.getByRole('button', { name, exact: true });
      const samples = shipping
        ? [['SO-81', 'standard', 4], ['SO-81', 'overnight', 16], ['SO-92', 'express', 9], ['SO-92', 'overnight', 16]]
        : [['Harbor walk', 2, 36], ['Harbor walk', 3, 54], ['Museum tour', 4, 48], ['Museum tour', 3, 36]];
      const observed = [await state(...samples[0])];
      const confirmations = [];
      for (const index of [1, 3]) {
        if (index === 3) {
          await button(change).click();
          observed.push(await state(...samples[2]));
        }
        const [name, value, price] = samples[index];
        if (shipping) await input.selectOption(value);
        else await button(index === 1 ? 'More' : 'Fewer').click();
        observed.push(await state(name, value, price));
        await button('Confirm').click();
        await settle();
        confirmations.push(await hasLine(`Confirmed: ${name} / ${value}`));
      }
      await button(change).click();
      observed.push(await state(...samples[0]));
      check('record', observed.every(row => row.record), 'Expected the active record’s label and value before and after each interaction and switch.');
      check('interaction', observed.every(row => row.calculation) && confirmations.every(Boolean), 'Expected live totals and both confirmations to reflect the selected values.');
    }, { entry: 'src/observe.ts', patch: { 'src/observe.ts': probe } });
  }
  return { prompt, kind: 'edit', files, editable: ['src/app.ts', 'src/app.html', 'src/main.ts'], solution, mutations, judge };
}
