'use strict';
// Route public browser checks through the same review a player opens.
// The advanced tools remain available while automated measurements run.
const humanizeDialog=page=>page.locator('dialog[aria-label="Humanize"][open]');
async function openHumanize(page) {
  await page.getByRole('button',{name:'Humanize',exact:true}).first().click();
  const panel=humanizeDialog(page);
  await panel.waitFor();
  return panel;
}
async function advancedTools(page) {
  const panel=humanizeDialog(page);
  if(!await panel.isVisible())await openHumanize(page);
  const summary=panel.locator('summary').filter({hasText:'Advanced tools'});
  if(!await summary.evaluate(s=>s.parentElement.open))await summary.click();
  const tools=panel.locator('details.composition-tools .tools');
  await tools.waitFor();
  return tools;
}
async function openAdvanced(page,name) {
  const tools=await advancedTools(page);
  await tools.getByRole('button',{name,exact:true}).click();
  await humanizeDialog(page).waitFor({state:'hidden'});
}
module.exports={openHumanize,humanizeDialog,advancedTools,openAdvanced};
