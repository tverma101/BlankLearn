/** Starter notes: a short biology topic with clear key terms, a formula and LaTeX math. */
export const SAMPLE_TITLE = 'Cellular respiration';

/** The sample's reserved id. Its address works in every browser, saved or not. */
export const SAMPLE_ID = 'sample000';

export const SAMPLE_MARKDOWN = `# Cellular respiration

Cellular respiration is how cells release the energy stored in glucose and save it as $\\text{ATP}$.

## Molecules

- **ATP** is the molecule cells use to carry energy for immediate use.
- **NADH** is the electron carrier that brings high-energy electrons to the chain.
- **Oxygen** is the final electron acceptor, combining with hydrogen to form water.

## Stages of respiration

- **Glycolysis** is the first stage, splitting one glucose into two pyruvate in the cytoplasm.
- **Pyruvate oxidation** is the step that turns pyruvate into acetyl-CoA inside the mitochondrion.
- **Krebs cycle** is the loop that strips electrons from acetyl-CoA and releases carbon dioxide.
- **Oxidative phosphorylation** is the stage that makes most of the ATP, about 32 molecules per glucose.

## Parts of the cell

- **Electron transport chain** is the set of membrane proteins that pass electrons along and pump protons.
- **Mitochondria** are the organelles where the later stages of respiration happen.

## Kinds of metabolism

- **Fermentation** is the backup pathway that keeps glycolysis running when there is no oxygen.
- **Catabolism** is the breaking of large molecules into smaller ones, releasing energy.
- **Anabolism** is the building of large molecules from smaller ones, using energy.

## The overall equation

$$\\text{C}_6\\text{H}_{12}\\text{O}_6 + 6\\,\\text{O}_2 \\rightarrow 6\\,\\text{CO}_2 + 6\\,\\text{H}_2\\text{O} + \\text{energy}$$

One glucose in, carbon dioxide and water out, with about 36 ATP saved in all.
`;

/** The sample as it was until Sort, with every term under one heading. Older versions saved it to libraries unasked (recent.ts). */
export const OLD_SAMPLE_MARKDOWN = (() => {
  const terms = SAMPLE_MARKDOWN.split('\n').filter((line) => line.startsWith('- **'));
  const was = [0, 3, 4, 5, 7, 6, 1, 2, 9, 10, 11, 8].map((at) => terms[at]).join('\n');
  return SAMPLE_MARKDOWN.replace(/## Molecules[^]*?(?=\n\n## The overall)/, () => `## Key terms\n\n${was}`);
})();
