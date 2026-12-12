// Study home: starter topics.
// A wide pool of starter topics; the home board shows a fresh random handful.
export const SUGGESTIONS = [
  ["How does backpropagation work?", "Machine learning"],
  ["What is a neural network, really?", "Machine learning"],
  ["How do large language models predict words?", "AI"],
  ["Teach me derivatives from scratch", "Calculus"],
  ["What does an integral actually measure?", "Calculus"],
  ["Why is the sky blue?", "Physics"],
  ["How does gravity bend light?", "Physics"],
  ["What is quantum entanglement?", "Physics"],
  ["Why does ice float on water?", "Chemistry"],
  ["How do batteries store energy?", "Chemistry"],
  ["What makes a chemical bond?", "Chemistry"],
  ["How do I solve quadratic equations?", "Algebra"],
  ["What are logarithms and why use them?", "Algebra"],
  ["Explain recursion with examples", "Programming"],
  ["How does a hash table work?", "Programming"],
  ["What happens when I type a URL in a browser?", "Computer science"],
  ["How does public-key encryption work?", "Computer science"],
  ["What is Big-O notation?", "Computer science"],
  ["What is an eigenvector, intuitively?", "Linear algebra"],
  ["What does a matrix do to space?", "Linear algebra"],
  ["How does compound interest work?", "Finance"],
  ["How do index funds work?", "Finance"],
  ["What causes inflation?", "Economics"],
  ["Why do prices follow supply and demand?", "Economics"],
  ["How do vaccines train the immune system?", "Biology"],
  ["How does DNA store information?", "Biology"],
  ["How do neurons send signals?", "Neuroscience"],
  ["How does the heart pump blood?", "Anatomy"],
  ["What is Bayes' theorem?", "Statistics"],
  ["What does a p-value really mean?", "Statistics"],
  ["How do I think about probability?", "Probability"],
  ["Why are prime numbers important?", "Number theory"],
  ["What is the Pythagorean theorem and why is it true?", "Geometry"],
  ["How do sine and cosine work?", "Trigonometry"],
  ["What caused World War I?", "History"],
  ["Why did the Roman Empire fall?", "History"],
  ["How did the Industrial Revolution change the world?", "History"],
  ["How do plate tectonics shape continents?", "Geology"],
  ["What causes the seasons?", "Earth science"],
  ["How do black holes form?", "Astronomy"],
  ["How big is the universe?", "Astronomy"],
  ["How does climate change work?", "Climate"],
  ["How does photosynthesis work?", "Biology"],
  ["What is evolution by natural selection?", "Biology"],
  ["How do I write a strong essay?", "Writing"],
  ["What are the basic rules of English grammar?", "Language"],
  ["How do I start learning Spanish?", "Languages"],
  ["What is Stoicism?", "Philosophy"],
  ["What is the trolley problem?", "Ethics"],
  ["How does memory work in the brain?", "Psychology"],
  ["What is cognitive bias?", "Psychology"],
  ["How does a car engine work?", "Engineering"],
  ["How do transistors work?", "Electronics"],
  ["What is Ohm's law?", "Electronics"],
  ["How does the stock market work?", "Finance"],
  ["How does GPS find my location?", "Technology"],
  ["How does the internet move data?", "Networking"],
  ["What is music theory, from scratch?", "Music"],
  ["How do I read a balance sheet?", "Accounting"],
  ["How do elections and voting systems work?", "Civics"],
];
export const SUGGESTION_COUNT = 8;

// A random handful of suggestions, preferring different subjects.
export function pickSuggestions(pool = SUGGESTIONS, count = SUGGESTION_COUNT, random = Math.random) {
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const picked = [], seen = new Set();
  for (const item of shuffled) if (picked.length < count && !seen.has(item[1])) { seen.add(item[1]); picked.push(item); }
  for (const item of shuffled) if (picked.length < count && !picked.includes(item)) picked.push(item);
  return picked;
}
