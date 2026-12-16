// The language of text the service writes itself: the daily, the retro and
// phone notifications. 'auto' follows MRMAK_LANGUAGE, then the system locale.
export function resolveLanguage(setting) {
  if (setting === 'fr' || setting === 'en') return setting;
  const env = process.env.MRMAK_LANGUAGE;
  if (env === 'fr' || env === 'en') return env;
  return /^fr\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale || '') ? 'fr' : 'en';
}

const fr = {
  'Waiting for you': 'Vous attend',
  'Finished · your turn': 'Terminé · à vous',
  'Daily': 'Daily',
  '{done} done · {doing} in progress': '{done} fait · {doing} en cours',
  ' · {blocked} waiting for you': ' · {blocked} vous attend',
  'Daily · {date}': 'Daily · {date}',
  '_No active sprint: showing every story._': '_Aucun sprint actif : toutes les stories sont affichées._',
  ' — chat: {name}': ' — conversation : {name}',
  ' · ends {date}': ' · fin le {date}',
  'Progress: {done} / {total} points done.': 'Avancement : {done} / {total} points terminés.',
  'Done since yesterday': 'Terminé depuis hier',
  'Nothing finished in the last 24 hours.': 'Rien de terminé ces dernières 24 heures.',
  'In progress': 'En cours',
  'Nothing in progress.': 'Rien en cours.',
  'Ready for review': 'Prêt pour la revue',
  'Nothing waiting for review.': 'Rien en attente de revue.',
  'Blocked · waiting for you': 'Bloqué · vous attend',
  'No chat is waiting for you.': 'Aucune conversation ne vous attend.',
  'Approvals in the last 24 hours': 'Validations des dernières 24 heures',
  '{total} answered · {phone} from the phone · {refused} refused or cancelled': 'Réponses : {total} · depuis le téléphone : {phone} · refusées ou annulées : {refused}',
  '_No question answered through Mr. Mak._': '_Aucune question répondue via Mr. Mak._',
  'Retro · {name}': 'Rétro · {name}',
  '**Goal:** {goal}': '**Objectif :** {goal}',
  '_No sprint goal was set._': "_Aucun objectif de sprint n'a été fixé._",
  '{done} / {total} points delivered': '{done} / {total} points livrés',
  'Delivered': 'Livré',
  '_Nothing reached Done._': '_Rien n’est arrivé à Terminé._',
  'Not finished · back to the backlog': 'Non terminé · retour au backlog',
  '_Everything planned was delivered._': '_Tout ce qui était prévu a été livré._',
  'Signals': 'Signaux',
  'Plan usage': 'Utilisation des abonnements',
  'Claude · 5 hours': 'Claude · 5 heures',
  'Claude · 7 days': 'Claude · 7 jours',
  'Codex · short window': 'Codex · fenêtre courte',
  'Codex · weekly window': 'Codex · fenêtre hebdomadaire',
  'resets {when}': 'remise à zéro {when}',
  '5 h': '5 h',
  '7 days': '7 jours',
  '- Merged without passing acceptance tests: {list}': '- Fusionné sans recette réussie : {list}',
  '- Average cycle time: {value}': '- Temps de cycle moyen : {value}',
  'not measured': 'non mesuré',
  '- Stories sent back from review: {count}': '- Stories renvoyées depuis la revue : {count}',
  '- Velocity: {points} points': '- Vélocité : {points} points',
  ' · previous sprints: {list}': ' · sprints précédents : {list}',
  'What went well': 'Ce qui a bien marché',
  'What to improve': 'Ce qu’on améliore',
  'One action for the next sprint': 'Une action pour le prochain sprint',
  '{value} h': '{value} h',
  '{value} days': '{value} jours',
  'Review approved · ready to merge': 'Revue approuvée · prête à fusionner',
  'Acceptance tests passed · ready for production': 'Recette réussie · prête pour la prod',
  'Acceptance tests could not be verified · needs you': 'Recette non vérifiable · à vous',
  'Review: still changes after {round} rounds · needs you': 'Revue : encore des corrections après {round} tours · à vous',
  "The tester reported failures.": "Le testeur a signalé des échecs.",
  "The test command failed (exit {code}).": "La commande de tests a échoué (code {code}).",
  "The test command failed (exit {code}, timed out).": "La commande de tests a échoué (code {code}, délai dépassé).",
  "Criteria without a passing test: {list}.": "Critères sans test qui passe : {list}.",
  "The tester changed files that are not tests: {list}.": "Le testeur a modifié des fichiers qui ne sont pas des tests : {list}.",
  "Acceptance tests round {round} of \"{title}\" failed.": "Le tour de recette {round} de « {title} » a échoué.",
  "Mr. Mak ran `{command}` on {branch} (exit {code}). Log: {log}": "Mr. Mak a lancé `{command}` sur {branch} (code {code}). Journal : {log}",
  "Fix only what makes these tests fail, on the story branch (keep the tester's tests and everything else identical), commit, and reply with each fix and the passing command output. The review and the tests run again.": "Corrigez seulement ce qui fait échouer ces tests, sur la branche de la story (gardez les tests du testeur et tout le reste identique), committez, puis répondez avec chaque correction et la sortie de la commande qui passe. La revue et les tests repassent ensuite.",
};
export function translator(language) {
  return (text, values = {}) => {
    let out = language === 'fr' ? fr[text] ?? text : text;
    for (const [name, value] of Object.entries(values)) out = out.replaceAll(`{${name}}`, String(value));
    return out;
  };
}
