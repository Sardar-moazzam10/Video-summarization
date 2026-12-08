const views = [...document.querySelectorAll('[data-view]')];
const viewButtons = [...document.querySelectorAll('[data-view-target]')];
const navItems = [...document.querySelectorAll('.nav-item[data-view-target], .mobile-nav [data-view-target]')];
const pageLabel = document.getElementById('currentPageLabel');
const sidebar = document.getElementById('sidebar');
const scrim = document.getElementById('sidebarScrim');

const labels = {
  home: 'Home',
  search: 'Search videos',
  studio: 'Fusion studio',
  processing: 'Processing',
  result: 'Fusion result',
};

function showView(name) {
  views.forEach((view) => view.classList.toggle('is-active', view.dataset.view === name));
  navItems.forEach((button) => button.classList.toggle('is-active', button.dataset.viewTarget === name));
  pageLabel.textContent = labels[name] || 'Workspace';
  sidebar.classList.remove('is-open');
  scrim.classList.remove('is-visible');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

viewButtons.forEach((button) => button.addEventListener('click', () => showView(button.dataset.viewTarget)));

document.getElementById('mobileMenu').addEventListener('click', () => {
  sidebar.classList.add('is-open');
  scrim.classList.add('is-visible');
});
scrim.addEventListener('click', () => {
  sidebar.classList.remove('is-open');
  scrim.classList.remove('is-visible');
});

document.getElementById('homeCreate').addEventListener('click', () => {
  const value = document.getElementById('homeSearch').value.trim();
  showView('search');
  if (value) document.getElementById('mainSearch').value = value;
});
document.getElementById('homeSearch').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') document.getElementById('homeCreate').click();
});

document.querySelectorAll('.search-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.search-tab').forEach((item) => item.classList.remove('is-active'));
    tab.classList.add('is-active');
    const input = document.getElementById('mainSearch');
    input.placeholder = tab.dataset.searchMode === 'spoken'
      ? 'Search for an exact idea spoken inside videos'
      : 'Search YouTube by title or topic';
  });
});

const selected = new Set();
const dock = document.getElementById('selectionDock');
const selectedCount = document.getElementById('selectedCount');
const selectionDuration = document.getElementById('selectionDuration');

function renderSelection() {
  document.querySelectorAll('.video-card').forEach((card) => {
    const active = selected.has(card.dataset.id);
    card.classList.toggle('is-selected', active);
    const label = card.querySelector('.select-label');
    if (label) label.textContent = active ? 'Source selected' : 'Select source';
  });
  selectedCount.textContent = selected.size;
  selectionDuration.textContent = selected.size
    ? `${selected.size === 1 ? '24' : selected.size === 2 ? '43' : '84'} min combined source`
    : 'Choose videos to start your fusion';
  dock.classList.toggle('is-visible', selected.size > 0);
}

document.querySelectorAll('[data-select]').forEach((button) => {
  button.addEventListener('click', () => {
    const id = button.dataset.select;
    selected.has(id) ? selected.delete(id) : selected.add(id);
    renderSelection();
  });
});
document.getElementById('clearSelection').addEventListener('click', () => {
  selected.clear();
  renderSelection();
});
document.getElementById('reviewFusion').addEventListener('click', () => showView('studio'));

document.getElementById('searchButton').addEventListener('click', () => {
  const grid = document.getElementById('videoGrid');
  grid.classList.add('is-loading');
  showToast('Search updated', 'Fresh source recommendations are ready.');
  setTimeout(() => grid.classList.remove('is-loading'), 500);
});

document.querySelectorAll('#durationGrid button').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('#durationGrid button').forEach((item) => item.classList.remove('is-active'));
    button.classList.add('is-active');
    document.getElementById('planDuration').textContent = `${button.dataset.duration} minutes`;
  });
});

document.querySelectorAll('#styleGrid button').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('#styleGrid button').forEach((item) => item.classList.remove('is-active'));
    button.classList.add('is-active');
    document.getElementById('planStyle').textContent = button.querySelector('strong').textContent;
  });
});

document.getElementById('createFusion').addEventListener('click', () => {
  showView('processing');
  showToast('Fusion started', 'You can safely continue working while it processes.');
});

document.querySelectorAll('[data-result-tab]').forEach((button) => {
  button.addEventListener('click', () => {
    const tab = button.dataset.resultTab;
    document.querySelectorAll('[data-result-tab]').forEach((item) => item.classList.toggle('is-active', item === button));
    document.querySelectorAll('[data-result-panel]').forEach((panel) => panel.classList.toggle('is-active', panel.dataset.resultPanel === tab));
  });
});

document.querySelectorAll('.suggested-questions button').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelector('.ask-input input').value = button.textContent;
    document.querySelector('.ask-input input').focus();
  });
});

const toast = document.getElementById('toast');
let toastTimer;
function showToast(title, message) {
  toast.querySelector('strong').textContent = title;
  toast.querySelector('small').textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2600);
}
document.querySelectorAll('.toast-trigger').forEach((button) => {
  button.addEventListener('click', () => showToast('Ready to export', 'The concept action works—no blocking browser alerts.'));
});

document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'n' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
    showView('search');
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    showView('search');
    setTimeout(() => document.getElementById('mainSearch').focus(), 50);
  }
});

renderSelection();
