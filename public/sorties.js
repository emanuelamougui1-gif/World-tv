// Catalogue d'information : titres et recherche de bande-annonce, aucun film diffusé ici
(() => {
  if (location.search.includes('watch=')) return;
  const FILMS = {
    2025: 'Captain America: Brave New World|Mickey 17|Snow White|A Minecraft Movie|Sinners|Thunderbolts*|Lilo & Stitch|Mission: Impossible – The Final Reckoning|Karate Kid: Legends|Ballerina|How to Train Your Dragon|Elio|28 Years Later|F1|Jurassic World Rebirth|Superman|The Fantastic Four: First Steps|The Naked Gun|Weapons|Freakier Friday|The Conjuring: Last Rites|One Battle After Another|Tron: Ares|Predator: Badlands|Wicked: For Good|Zootopia 2|Avatar: Fire and Ash|Final Destination Bloodlines|Warfare|Black Bag|The Monkey|Companion|Materialists|KPop Demon Hunters',
    2024: 'Dune: Part Two|Inside Out 2|Deadpool & Wolverine|Despicable Me 4|Wicked|Moana 2|Mufasa: The Lion King|Gladiator II|Beetlejuice Beetlejuice|Godzilla x Kong: The New Empire|Kung Fu Panda 4|Venom: The Last Dance|Bad Boys: Ride or Die|Kingdom of the Planet of the Apes|Twisters|It Ends with Us|Sonic the Hedgehog 3|Alien: Romulus|The Wild Robot|Transformers One|A Quiet Place: Day One|Furiosa: A Mad Max Saga|The Fall Guy|Joker: Folie à Deux|Ghostbusters: Frozen Empire|Civil War|Challengers|Nosferatu|Anora|Conclave|The Substance|Longlegs|Le Comte de Monte-Cristo|L’Amour ouf|Un p’tit truc en plus'
  };
  const all = Object.entries(FILMS).flatMap(([an, l]) => l.split('|').map(titre => ({ titre, an }))).reverse()
    .sort((a, b) => b.an - a.an || a.titre.localeCompare(b.titre));
  const safe = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  document.head.insertAdjacentHTML('beforeend', `<style>
#sortiesBtn{display:block;width:100%;margin:0 0 10px;padding:13px;border-radius:99px;font-weight:800}
#sorties{width:100%;max-width:640px;height:100%;max-height:100%;margin:auto;border:0;padding:14px;background:#070b1a}
#sorties input{width:100%;margin:10px 0}#sorties ul{list-style:none;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:10px}
#sorties a{display:flex;flex-direction:column;justify-content:space-between;gap:8px;height:100%;min-height:96px;padding:12px;border-radius:16px;text-decoration:none;color:#fff;background:linear-gradient(140deg,#1d3fbf,#4a1d6e)}</style>`);
  document.querySelector('main').insertAdjacentHTML('afterbegin', '<button id="sortiesBtn" type="button">🍿 Sorties 2024-2025</button>');
  document.body.insertAdjacentHTML('beforeend', '<dialog id="sorties"><button type="button">✕ Fermer</button><input type="search" placeholder="Chercher un film"><ul></ul></dialog>');
  const box = document.querySelector('#sorties'), list = box.querySelector('ul'), input = box.querySelector('input');
  const draw = () => {
    list.innerHTML = all.filter(f => f.titre.toLowerCase().includes(input.value.trim().toLowerCase())).map(f =>
      `<li><a target="_blank" rel="noopener" href="https://www.youtube.com/results?search_query=${encodeURIComponent(f.titre + ' ' + f.an + ' bande annonce officielle')}"><b>${safe(f.titre)}</b><small>${f.an} · ▶ Bande-annonce</small></a></li>`).join('');
  };
  input.oninput = draw;
  box.querySelector('button').onclick = () => box.close();
  document.querySelector('#sortiesBtn').onclick = () => { draw(); box.showModal(); };
})();
