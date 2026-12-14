/**
 * 员工模板 & 项目技能库（P18）。
 *
 * 由 `ui/index.ts` 拼进同一个 IIFE；模板是项目级实体，技能库把
 * `<projectRoot>/.dsh/skills` 作为可编辑真源，并把全局技能作为只读候选。
 * 所有 DOM 都用 createElement/textContent 构造，不拼 innerHTML。
 */
import { IFLOW_TOOL_NAMES } from '@iflow/shared';

const TOOL_CATALOG_JSON = JSON.stringify(IFLOW_TOOL_NAMES);

export const CLIENT_TEMPLATES = `
  var TEMPLATE_TOOL_CATALOG = ${TOOL_CATALOG_JSON};
  var TEMPLATE_PERMISSION_KEYS = [
    'createWorker', 'interruptOthers', 'manageTemplates',
    'manageHandoffs', 'archiveChannel', 'interruptChannel'
  ];

  function templateClone(value) {
    return JSON.parse(JSON.stringify(value === undefined ? null : value));
  }
  function templateKindText(kind) {
    return kind === 'hr' ? t('kindHr') : t('kindNormal');
  }
  function templateKebab(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 80) return false;
    var parts = value.split('-');
    for (var i = 0; i < parts.length; i += 1) {
      if (!parts[i] || !/^[a-z0-9]+$/.test(parts[i])) return false;
    }
    return true;
  }
  function templateDefaultPermissions(kind) {
    var hr = kind === 'hr';
    return {
      createWorker: hr, interruptOthers: hr, manageTemplates: hr,
      manageHandoffs: true, archiveChannel: hr, interruptChannel: hr
    };
  }
  function templateHasCustomPermissions(tools) {
    var permissions = tools && tools.permissions;
    if (!permissions || typeof permissions !== 'object') return false;
    for (var i = 0; i < TEMPLATE_PERMISSION_KEYS.length; i += 1) {
      if (typeof permissions[TEMPLATE_PERMISSION_KEYS[i]] === 'boolean') return true;
    }
    return false;
  }
  function templateCloneDraft(template, fresh) {
    var source = template || {};
    return {
      id: source.id || null,
      name: source.name || '',
      kind: source.kind || 'normal',
      persona: source.persona || '',
      presetId: source.presetId || (fresh ? 'standard' : ''),
      model: source.model || (fresh ? 'deepseek-flash' : ''),
      tools: source.tools ? templateClone(source.tools) : {},
      skills: Array.isArray(source.skills) ? source.skills.slice() : [],
      listenPolicy: source.listenPolicy ? templateClone(source.listenPolicy) : { level: 'mention' },
      roleplay: {
        enabled: !!(source.roleplay && source.roleplay.enabled),
        style: (source.roleplay && source.roleplay.style) || ''
      },
      defaultBudget: source.defaultBudget ? templateClone(source.defaultBudget) : {}
    };
  }

  function renderTemplates(slug) {
    stopEvents();
    stopChannelPoll();
    stopAdminPoll();
    stopQueuePoll();
    state.current = slug;
    state.page = 'templates';
    var view = $('view');
    clear(view);
    var root = document.createElement('section');
    root.className = 'templates-page';
    root.id = 'templates-page';
    root.setAttribute('aria-busy', 'true');
    root.appendChild(text('p', t('loading'), 'muted'));
    view.appendChild(root);

    var data = {
      project: null,
      templates: [],
      skills: [],
      roots: { project: '', global: '' },
      editingId: null,
      draft: null
    };
    var dom = { list: null, editor: null, library: null, count: null };
    var skillPickerRefresh = null;

    function findTemplate(id) {
      for (var i = 0; i < data.templates.length; i += 1) {
        if (data.templates[i].id === id) return data.templates[i];
      }
      return null;
    }
    function reloadSkills() {
      return api('/v1/projects/' + enc(slug) + '/skills').then(function (body) {
        data.skills = body.items || [];
        data.roots = body.roots || { project: '', global: '' };
      });
    }
    function upsertTemplate(template) {
      var found = false;
      data.templates = data.templates.map(function (item) {
        if (item.id !== template.id) return item;
        found = true;
        return template;
      });
      if (!found) data.templates.push(template);
    }
    function refreshSkillsAndUI() {
      return reloadSkills().then(function () {
        renderLibrary();
        if (skillPickerRefresh) skillPickerRefresh();
      }).catch(function (error) {
        toast(t('actionFailed') + ': ' + error.message);
      });
    }

    function loadAll() {
      root.setAttribute('aria-busy', 'true');
      return Promise.all([
        api('/v1/projects/' + enc(slug)),
        api('/v1/projects/' + enc(slug) + '/templates'),
        api('/v1/projects/' + enc(slug) + '/skills')
      ]).then(function (results) {
        data.project = results[0];
        data.templates = results[1].items || [];
        data.skills = results[2].items || [];
        data.roots = results[2].roots || { project: '', global: '' };
        if (data.editingId) {
          var current = findTemplate(data.editingId);
          data.editingId = current ? current.id : null;
          data.draft = current ? templateCloneDraft(current) : null;
        }
        if (!data.draft && data.templates.length > 0) {
          data.editingId = data.templates[0].id;
          data.draft = templateCloneDraft(data.templates[0]);
        }
        renderPage();
      }).catch(function (error) {
        root.setAttribute('aria-busy', 'false');
        clear(root);
        root.appendChild(text('h1', t('templates'), 'templates-title'));
        root.appendChild(text('p', t('templatesHint'), 'templates-subtitle'));
        root.appendChild(text('p', t('actionFailed') + ': ' + error.message, 'error'));
        root.appendChild(button(t('retry'), 'ghost', function () { loadAll(); }));
      });
    }

    function renderPage() {
      root.setAttribute('aria-busy', 'false');
      clear(root);
      var header = document.createElement('header');
      header.className = 'templates-head';
      var heading = document.createElement('div');
      heading.appendChild(text('h1', t('templates'), 'templates-title'));
      heading.appendChild(text('p', t('templatesHint'), 'templates-subtitle'));
      header.appendChild(heading);
      var headerActions = document.createElement('div');
      headerActions.className = 'template-actions';
      headerActions.appendChild(button(t('newTemplate'), 'primary', function () { startNewTemplate(); }));
      headerActions.appendChild(button(t('refresh'), 'ghost', function () { loadAll(); }));
      header.appendChild(headerActions);
      root.appendChild(header);

      var layout = document.createElement('div');
      layout.className = 'template-layout';
      var listPane = document.createElement('aside');
      listPane.className = 'template-list-pane';
      var listHead = document.createElement('div');
      listHead.className = 'template-list-head';
      listHead.appendChild(text('h2', t('templates')));
      dom.count = text('span', '', 'muted');
      listHead.appendChild(dom.count);
      listPane.appendChild(listHead);
      dom.list = document.createElement('div');
      dom.list.className = 'template-list';
      dom.list.id = 'template-list';
      listPane.appendChild(dom.list);
      layout.appendChild(listPane);
      dom.editor = document.createElement('section');
      dom.editor.className = 'template-editor-pane';
      dom.editor.id = 'template-editor';
      layout.appendChild(dom.editor);
      root.appendChild(layout);

      dom.library = document.createElement('section');
      dom.library.className = 'skills-library';
      dom.library.id = 'skills-library';
      root.appendChild(dom.library);

      renderTemplateList();
      renderEditor();
      renderLibrary();
    }

    function renderTemplateList() {
      if (!dom.list) return;
      clear(dom.list);
      dom.count.textContent = data.templates.length > 0 ? '(' + data.templates.length + ')' : '';
      if (!data.templates.length) {
        dom.list.appendChild(text('p', t('noTemplates'), 'empty empty-compact'));
        return;
      }
      data.templates.forEach(function (template) {
        var card = document.createElement('button');
        card.type = 'button';
        card.className = 'template-card';
        card.setAttribute('data-template', template.id);
        if (data.editingId === template.id) card.setAttribute('aria-current', 'true');
        var top = document.createElement('span');
        top.className = 'template-card-head';
        top.appendChild(text('span', template.name, 'template-card-name'));
        top.appendChild(text('span', templateKindText(template.kind), 'chip chip-kind' + (template.kind === 'hr' ? ' chip-kind-hr' : '')));
        card.appendChild(top);
        var meta = document.createElement('span');
        meta.className = 'template-card-meta';
        meta.appendChild(text('span', template.presetId || '-'));
        meta.appendChild(text('span', '·'));
        meta.appendChild(text('span', template.model || '-'));
        meta.appendChild(text('span', '·'));
        meta.appendChild(text('span', (template.skills || []).length + ' ' + t('skills')));
        if (template.roleplay && template.roleplay.enabled) {
          meta.appendChild(text('span', '·'));
          meta.appendChild(text('span', t('roleplayOn')));
        }
        card.appendChild(meta);
        if (template.persona) {
          card.appendChild(text('span', template.persona.slice(0, 120), 'template-card-persona'));
        }
        card.addEventListener('click', function () { selectTemplate(template.id); });
        dom.list.appendChild(card);
      });
    }

    function startNewTemplate() {
      data.editingId = null;
      data.draft = templateCloneDraft(null, true);
      renderTemplateList();
      renderEditor();
    }
    function selectTemplate(id) {
      var template = findTemplate(id);
      if (!template) return;
      data.editingId = id;
      data.draft = templateCloneDraft(template);
      renderTemplateList();
      renderEditor();
    }

    function renderEditor() {
      if (!dom.editor) return;
      skillPickerRefresh = null;
      clear(dom.editor);
      if (!data.draft) {
        dom.editor.appendChild(text('p', data.templates.length > 0 ? t('templateSelectHint') : t('noTemplates'), 'empty empty-compact'));
        dom.editor.appendChild(text('p', t('templatesHint'), 'template-hint'));
        return;
      }
      var draft = data.draft;
      var editing = data.editingId !== null;
      var saving = false;
      var form = document.createElement('form');
      form.className = 'template-form';
      form.id = 'template-form';
      form.setAttribute('novalidate', 'novalidate');
      var head = document.createElement('div');
      head.className = 'template-editor-head';
      head.appendChild(text('h2', editing ? t('editTemplate') : t('newTemplate')));
      var headKind = text('span', templateKindText(draft.kind), 'chip chip-kind' + (draft.kind === 'hr' ? ' chip-kind-hr' : ''));
      headKind.id = 'template-editor-kind';
      head.appendChild(headKind);
      form.appendChild(head);

      function addField(labelText, control, wide, hintText) {
        var label = document.createElement('label');
        label.className = 'template-field' + (wide ? ' wide' : '');
        label.appendChild(text('span', labelText));
        label.appendChild(control);
        if (hintText) label.appendChild(text('span', hintText, 'template-hint'));
        return label;
      }
      function makeSelect(id, pairs, value) {
        var select = document.createElement('select');
        select.id = id;
        pairs.forEach(function (pair) {
          var option = document.createElement('option');
          option.value = pair[0];
          option.textContent = pair[1];
          if (pair[0] === value) option.selected = true;
          select.appendChild(option);
        });
        return select;
      }

      var grid = document.createElement('div');
      grid.className = 'template-form-grid';
      var nameInput = document.createElement('input');
      nameInput.id = 'template-name';
      nameInput.required = true;
      nameInput.maxLength = 120;
      nameInput.value = draft.name;
      grid.appendChild(addField(t('templateName'), nameInput));

      var kindSelect = makeSelect('template-kind', [['normal', t('kindNormal')], ['hr', t('kindHr')]], draft.kind);
      grid.appendChild(addField(t('templateKind'), kindSelect));

      var presetInput = document.createElement('input');
      presetInput.id = 'template-preset';
      presetInput.maxLength = 120;
      presetInput.value = draft.presetId;
      grid.appendChild(addField(t('templatePreset'), presetInput));

      var modelInput = document.createElement('input');
      modelInput.id = 'template-model';
      modelInput.maxLength = 120;
      modelInput.value = draft.model;
      grid.appendChild(addField(t('templateModel'), modelInput));

      var listenSelect = makeSelect('template-listen', [['mention', 'mention'], ['full', 'full'], ['silent', 'silent']], draft.listenPolicy.level || 'mention');
      grid.appendChild(addField(t('templateListen'), listenSelect));

      var personaInput = document.createElement('textarea');
      personaInput.id = 'template-persona';
      personaInput.rows = 5;
      personaInput.maxLength = 10000;
      personaInput.value = draft.persona;
      grid.appendChild(addField(t('templatePersona'), personaInput, true));

      var budgetBox = document.createElement('fieldset');
      budgetBox.className = 'template-fieldset wide';
      budgetBox.appendChild(text('legend', t('templateBudget')));
      var budgetGrid = document.createElement('div');
      budgetGrid.className = 'template-form-grid';
      var budgetTotal = document.createElement('input');
      budgetTotal.id = 'template-budget-total';
      budgetTotal.type = 'number';
      budgetTotal.min = '0';
      budgetTotal.step = '1';
      budgetTotal.value = typeof draft.defaultBudget.totalCents === 'number' ? String(draft.defaultBudget.totalCents) : '';
      budgetGrid.appendChild(addField(t('defaultBudgetTotal'), budgetTotal));
      var budgetPerTask = document.createElement('input');
      budgetPerTask.id = 'template-budget-per-task';
      budgetPerTask.type = 'number';
      budgetPerTask.min = '0';
      budgetPerTask.step = '1';
      budgetPerTask.value = typeof draft.defaultBudget.perTaskCents === 'number' ? String(draft.defaultBudget.perTaskCents) : '';
      budgetGrid.appendChild(addField(t('defaultBudgetPerTask'), budgetPerTask));
      var budgetPeriod = makeSelect(
        'template-budget-period',
        [['total', t('periodTotal')], ['day', t('periodDay')], ['week', t('periodWeek')], ['month', t('periodMonth')]],
        draft.defaultBudget.period || 'total'
      );
      budgetGrid.appendChild(addField(t('defaultBudgetPeriod'), budgetPeriod));
      budgetBox.appendChild(budgetGrid);
      grid.appendChild(budgetBox);
      form.appendChild(grid);

      // 角色扮演
      var roleplayBox = document.createElement('fieldset');
      roleplayBox.className = 'template-fieldset';
      roleplayBox.id = 'template-roleplay-section';
      roleplayBox.appendChild(text('legend', t('roleplay')));
      var roleplayToggle = document.createElement('label');
      roleplayToggle.className = 'template-checkline';
      var roleplayEnabled = document.createElement('input');
      roleplayEnabled.type = 'checkbox';
      roleplayEnabled.id = 'template-roleplay-enabled';
      roleplayEnabled.checked = !!(draft.roleplay && draft.roleplay.enabled);
      roleplayToggle.appendChild(roleplayEnabled);
      roleplayToggle.appendChild(text('span', t('roleplayEnabled')));
      roleplayBox.appendChild(roleplayToggle);
      var roleplayLabel = document.createElement('label');
      roleplayLabel.className = 'roleplay-style';
      roleplayLabel.appendChild(text('span', t('roleplayStyle')));
      var roleplayStyle = document.createElement('textarea');
      roleplayStyle.id = 'template-roleplay-style';
      roleplayStyle.rows = 3;
      roleplayStyle.maxLength = 4000;
      roleplayStyle.value = (draft.roleplay && draft.roleplay.style) || '';
      roleplayLabel.appendChild(roleplayStyle);
      var roleplayCount = text('span', '', 'roleplay-count');
      roleplayLabel.appendChild(roleplayCount);
      roleplayBox.appendChild(roleplayLabel);
      roleplayBox.appendChild(text('p', t('templateRoleplayHint'), 'template-hint'));
      form.appendChild(roleplayBox);
      function syncRoleplay() {
        roleplayStyle.disabled = !roleplayEnabled.checked || saving;
        roleplayEnabled.disabled = saving;
        roleplayCount.textContent = roleplayStyle.value.length + ' / 4000';
      }
      roleplayEnabled.addEventListener('change', syncRoleplay);
      roleplayStyle.addEventListener('input', syncRoleplay);

      // 技能
      var skillsBox = document.createElement('fieldset');
      skillsBox.className = 'template-fieldset';
      skillsBox.appendChild(text('legend', t('skills')));
      var skillsTop = document.createElement('div');
      skillsTop.className = 'template-section-head';
      skillsTop.appendChild(text('p', t('templateSkillsHint'), 'template-hint'));
      var addSkillBtn = button(t('addSkill'), 'ghost mini', function () {
        openSkillEditor(null, function (savedSkill) {
          if (data.draft === draft && data.draft.skills.indexOf(savedSkill.name) < 0) {
            data.draft.skills.push(savedSkill.name);
          }
          refreshSkillsAndUI();
        });
      });
      addSkillBtn.id = 'template-add-skill';
      skillsTop.appendChild(addSkillBtn);
      skillsBox.appendChild(skillsTop);
      var skillPicker = document.createElement('div');
      skillPicker.id = 'template-skills-picker';
      skillsBox.appendChild(skillPicker);
      form.appendChild(skillsBox);

      function renderSkillPicker() {
        clear(skillPicker);
        var selected = draft.skills || [];
        var seen = {};
        var options = [];
        data.skills.forEach(function (skill) {
          if (!skill || !skill.name || seen[skill.name]) return;
          seen[skill.name] = true;
          options.push(skill);
        });
        options.sort(function (a, b) {
          if (a.source !== b.source) return a.source === 'project' ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        var missing = selected.filter(function (name) { return !seen[name]; });
        if (!options.length && !missing.length) {
          skillPicker.appendChild(text('p', t('noProjectSkills'), 'empty empty-compact'));
        } else {
          var pickerGrid = document.createElement('div');
          pickerGrid.className = 'template-skill-grid';
          function skillOption(skill, isMissing) {
            var checked = selected.indexOf(skill.name) >= 0;
            var label = document.createElement('label');
            label.className = 'template-skill-option' + (checked ? ' selected' : '') + (isMissing ? ' missing' : '');
            var checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = checked;
            checkbox.id = 'template-skill-' + skill.name;
            checkbox.setAttribute('data-skill', skill.name);
            label.appendChild(checkbox);
            var info = document.createElement('span');
            info.className = 'template-skill-info';
            var nameLine = document.createElement('span');
            nameLine.className = 'template-skill-name-line';
            nameLine.appendChild(text('span', skill.name, 'template-skill-name'));
            var sourceLabel = skill.source === 'project' ? t('skillSourceProject') : skill.source === 'global' ? t('skillSourceGlobal') : t('skillSourceMissing');
            nameLine.appendChild(text('span', sourceLabel, 'chip ' + (skill.source === 'missing' ? 'chip-archived' : 'chip-kind')));
            info.appendChild(nameLine);
            if (skill.description) info.appendChild(text('span', skill.description, 'template-skill-desc'));
            label.appendChild(info);
            checkbox.addEventListener('change', function () {
              if (checkbox.checked) {
                if (draft.skills.indexOf(skill.name) < 0) draft.skills.push(skill.name);
                label.classList.add('selected');
              } else {
                draft.skills = draft.skills.filter(function (item) { return item !== skill.name; });
                label.classList.remove('selected');
              }
            });
            return label;
          }
          options.forEach(function (skill) { pickerGrid.appendChild(skillOption(skill, false)); });
          missing.forEach(function (name) {
            pickerGrid.appendChild(skillOption({ name: name, description: '', source: 'missing' }, true));
          });
          skillPicker.appendChild(pickerGrid);
          if (missing.length) skillPicker.appendChild(text('p', t('selectedSkillsMissing'), 'template-warning'));
        }
      }
      renderSkillPicker();
      skillPickerRefresh = renderSkillPicker;

      // 工具策略
      var initialTools = draft.tools || {};
      var initialAllow = Array.isArray(initialTools.allow) ? initialTools.allow.slice() : [];
      var initialDeny = Array.isArray(initialTools.deny) ? initialTools.deny.slice() : [];
      var baseTools = templateClone(initialTools);
      delete baseTools.allow;
      delete baseTools.deny;
      delete baseTools.permissions;
      var extraToolNames = [];
      initialAllow.concat(initialDeny).forEach(function (name) {
        if (typeof name === 'string' && TEMPLATE_TOOL_CATALOG.indexOf(name) < 0 && extraToolNames.indexOf(name) < 0) extraToolNames.push(name);
      });
      extraToolNames.sort();
      var toolNames = TEMPLATE_TOOL_CATALOG.concat(extraToolNames);
      var checkedTools = {};
      if (initialAllow.length > 0) {
        toolNames.forEach(function (name) {
          if (initialAllow.indexOf(name) >= 0 && initialDeny.indexOf(name) < 0) checkedTools[name] = true;
        });
      } else {
        toolNames.forEach(function (name) { if (initialDeny.indexOf(name) < 0) checkedTools[name] = true; });
      }
      var toolsBox = document.createElement('fieldset');
      toolsBox.className = 'template-fieldset';
      toolsBox.id = 'template-tools-section';
      toolsBox.appendChild(text('legend', t('tools')));
      var whitelistLabel = document.createElement('label');
      whitelistLabel.className = 'template-checkline';
      var whitelistCheckbox = document.createElement('input');
      whitelistCheckbox.type = 'checkbox';
      whitelistCheckbox.id = 'template-tools-whitelist';
      whitelistCheckbox.checked = initialAllow.length > 0;
      whitelistLabel.appendChild(whitelistCheckbox);
      whitelistLabel.appendChild(text('span', t('toolsWhitelist')));
      toolsBox.appendChild(whitelistLabel);
      var toolsHint = text('p', '', 'template-hint');
      toolsBox.appendChild(toolsHint);
      var toolsGrid = document.createElement('div');
      toolsGrid.className = 'template-tool-grid';
      toolsGrid.id = 'template-tools-grid';
      toolNames.forEach(function (name) {
        var label = document.createElement('label');
        label.className = 'template-tool-option';
        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = !!checkedTools[name];
        checkbox.setAttribute('data-tool', name);
        label.appendChild(checkbox);
        label.appendChild(text('span', name));
        checkbox.addEventListener('change', function () {
          if (checkbox.checked) checkedTools[name] = true; else delete checkedTools[name];
        });
        toolsGrid.appendChild(label);
      });
      toolsBox.appendChild(toolsGrid);
      toolsBox.appendChild(text('p', t('toolsScopeHint'), 'template-hint'));
      function syncToolHint() {
        toolsHint.textContent = whitelistCheckbox.checked ? t('toolsWhitelistHint') : t('toolsBlacklistHint');
      }
      whitelistCheckbox.addEventListener('change', syncToolHint);
      syncToolHint();
      form.appendChild(toolsBox);

      function buildTools() {
        var next = templateClone(baseTools);
        if (whitelistCheckbox.checked) {
          var allow = toolNames.filter(function (name) { return checkedTools[name]; });
          if (allow.length > 0) {
            next.allow = allow;
            delete next.deny;
          } else {
            delete next.allow;
            next.deny = toolNames.slice();
          }
        } else {
          var deny = toolNames.filter(function (name) { return !checkedTools[name]; });
          if (deny.length > 0) next.deny = deny; else delete next.deny;
          delete next.allow;
        }
        return next;
      }

      // 权限
      var permBox = document.createElement('fieldset');
      permBox.className = 'template-fieldset';
      permBox.id = 'template-permissions-section';
      permBox.appendChild(text('legend', t('permissions')));
      var customLabel = document.createElement('label');
      customLabel.className = 'template-checkline';
      var customPermissions = document.createElement('input');
      customPermissions.type = 'checkbox';
      customPermissions.id = 'template-permissions-custom';
      customPermissions.checked = templateHasCustomPermissions(initialTools);
      customLabel.appendChild(customPermissions);
      customLabel.appendChild(text('span', t('permissionsCustom')));
      permBox.appendChild(customLabel);
      var permHint = text('p', '', 'template-hint');
      permBox.appendChild(permHint);
      var permGrid = document.createElement('div');
      permGrid.className = 'template-perm-grid';
      permGrid.id = 'template-perm-grid';
      var permCheckboxes = {};
      var initialPermissions = initialTools.permissions && typeof initialTools.permissions === 'object' ? initialTools.permissions : {};
      TEMPLATE_PERMISSION_KEYS.forEach(function (key) {
        var label = document.createElement('label');
        label.className = 'template-perm-option';
        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.setAttribute('data-permission', key);
        permCheckboxes[key] = checkbox;
        label.appendChild(checkbox);
        label.appendChild(text('span', workerPermissionText(key)));
        permGrid.appendChild(label);
      });
      permBox.appendChild(permGrid);
      function fillDefaultPermissions() {
        var defaults = templateDefaultPermissions(kindSelect.value);
        TEMPLATE_PERMISSION_KEYS.forEach(function (key) { permCheckboxes[key].checked = !!defaults[key]; });
      }
      function fillInitialPermissions() {
        var defaults = templateDefaultPermissions(kindSelect.value);
        TEMPLATE_PERMISSION_KEYS.forEach(function (key) {
          var override = initialPermissions[key];
          permCheckboxes[key].checked = typeof override === 'boolean' ? override : !!defaults[key];
        });
      }
      function syncPermissions() {
        TEMPLATE_PERMISSION_KEYS.forEach(function (key) {
          permCheckboxes[key].disabled = !customPermissions.checked || saving;
        });
        permHint.textContent = customPermissions.checked ? t('permissionsCustomHint') : t('permissionsDefaultHint');
      }
      if (customPermissions.checked) fillInitialPermissions(); else fillDefaultPermissions();
      syncPermissions();
      customPermissions.addEventListener('change', function () {
        if (!customPermissions.checked) fillDefaultPermissions();
        syncPermissions();
      });
      form.appendChild(permBox);

      kindSelect.addEventListener('change', function () {
        headKind.textContent = templateKindText(kindSelect.value);
        headKind.className = 'chip chip-kind' + (kindSelect.value === 'hr' ? ' chip-kind-hr' : '');
        if (!customPermissions.checked) fillDefaultPermissions();
      });
      nameInput.addEventListener('input', function () {
        data.draft.name = nameInput.value;
      });
      roleplayStyle.addEventListener('input', function () {
        data.draft.roleplay.style = roleplayStyle.value;
      });
      roleplayEnabled.addEventListener('change', function () {
        data.draft.roleplay.enabled = roleplayEnabled.checked;
      });
      syncRoleplay();

      var errorEl = document.createElement('p');
      errorEl.className = 'form-error';
      errorEl.id = 'template-form-error';
      errorEl.hidden = true;
      errorEl.setAttribute('role', 'alert');
      form.appendChild(errorEl);
      function showError(message) {
        errorEl.textContent = message;
        errorEl.hidden = false;
      }
      function parseBudgetCents(input) {
        var raw = input.value.trim();
        if (raw === '') return undefined;
        var value = Number(raw);
        if (!isFinite(value) || value < 0 || Math.floor(value) !== value) throw new Error(t('templateFormInvalid'));
        return value;
      }
      function collectPayload() {
        var name = nameInput.value.trim();
        if (!name) throw new Error(t('templateFormInvalid'));
        var totalCents = parseBudgetCents(budgetTotal);
        var perTaskCents = parseBudgetCents(budgetPerTask);
        var budget = templateClone(draft.defaultBudget || {});
        delete budget.totalCents;
        delete budget.perTaskCents;
        delete budget.period;
        if (totalCents !== undefined || perTaskCents !== undefined) {
          if (totalCents !== undefined) budget.totalCents = totalCents;
          if (perTaskCents !== undefined) budget.perTaskCents = perTaskCents;
          budget.period = budgetPeriod.value;
        }
        var tools = buildTools();
        if (customPermissions.checked) {
          var permissions = {};
          TEMPLATE_PERMISSION_KEYS.forEach(function (key) { permissions[key] = permCheckboxes[key].checked; });
          tools.permissions = permissions;
        } else {
          delete tools.permissions;
        }
        var listenPolicy = templateClone(draft.listenPolicy || {});
        listenPolicy.level = listenSelect.value;
        return {
          name: name,
          kind: kindSelect.value,
          persona: personaInput.value.trim() === '' ? null : personaInput.value,
          presetId: presetInput.value.trim() === '' ? null : presetInput.value.trim(),
          model: modelInput.value.trim() === '' ? null : modelInput.value.trim(),
          tools: tools,
          skills: draft.skills.filter(function (skill, index, list) { return list.indexOf(skill) === index; }),
          listenPolicy: listenPolicy,
          roleplay: {
            enabled: roleplayEnabled.checked,
            style: roleplayStyle.value.trim() === '' ? null : roleplayStyle.value
          },
          defaultBudget: budget
        };
      }
      var actions = document.createElement('div');
      actions.className = 'template-actions';
      var saveButton = button(editing ? t('templateSave') : t('templateCreate'), 'primary', submit);
      saveButton.id = 'template-save';
      actions.appendChild(saveButton);
      actions.appendChild(button(t('cancel'), 'ghost', function () {
        if (editing) {
          var current = findTemplate(data.editingId);
          data.draft = current ? templateCloneDraft(current) : null;
        } else if (data.templates.length > 0) {
          data.editingId = data.templates[0].id;
          data.draft = templateCloneDraft(data.templates[0]);
        } else {
          data.editingId = null;
          data.draft = null;
        }
        renderTemplateList();
        renderEditor();
      }));
      if (editing) {
        var deleteButton = button(t('deleteTemplate'), 'ghost danger', function () {
          var templateId = data.editingId;
          openSimpleConfirm({
            title: t('deleteTemplateTitle'),
            body: t('deleteTemplateBody'),
            confirmLabel: t('deleteTemplate'),
            danger: true,
            onConfirm: function () {
              return api('/v1/projects/' + enc(slug) + '/templates/' + enc(templateId), { method: 'DELETE' }).then(function () {
                data.templates = data.templates.filter(function (item) { return item.id !== templateId; });
                data.editingId = null;
                data.draft = null;
                if (data.templates.length > 0) {
                  data.editingId = data.templates[0].id;
                  data.draft = templateCloneDraft(data.templates[0]);
                }
                if (document.body.contains(root)) {
                  renderTemplateList();
                  renderEditor();
                  toast(t('templateDeleted'));
                }
              });
            }
          });
        });
        deleteButton.id = 'template-delete';
        actions.appendChild(deleteButton);
      }
      form.appendChild(actions);

      function submit() {
        if (saving) return;
        errorEl.hidden = true;
        var payload;
        try {
          payload = collectPayload();
        } catch (error) {
          showError(error.message);
          return;
        }
        saving = true;
        saveButton.disabled = true;
        var previousLabel = saveButton.textContent;
        saveButton.textContent = t('working');
        syncRoleplay();
        syncPermissions();
        var request = editing
          ? api('/v1/projects/' + enc(slug) + '/templates/' + enc(data.editingId), { method: 'PATCH', body: JSON.stringify(payload) })
          : api('/v1/projects/' + enc(slug) + '/templates', { method: 'POST', body: JSON.stringify(payload) });
        request.then(function (saved) {
          upsertTemplate(saved);
          data.editingId = saved.id;
          data.draft = templateCloneDraft(saved);
          saving = false;
          if (document.body.contains(root)) {
            renderTemplateList();
            renderEditor();
            toast(t('templateSaved'));
          }
        }).catch(function (error) {
          saving = false;
          saveButton.disabled = false;
          saveButton.textContent = previousLabel;
          syncRoleplay();
          syncPermissions();
          showError(t('actionFailed') + ': ' + error.message);
        });
      }
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        submit();
      });
      dom.editor.appendChild(form);
      if (!editing) nameInput.focus();
    }

    function skillPath(name) {
      return '/v1/projects/' + enc(slug) + '/skills/' + enc(name);
    }
    function openSkillEditor(existing, onSaved) {
      function build(detail, editing) {
        var overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.id = 'skill-modal-overlay';
        var dialog = document.createElement('div');
        dialog.className = 'modal-card skill-modal';
        dialog.id = 'skill-modal';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'skill-modal-title');
        var title = text('h2', editing ? t('editSkill') : t('newSkill'));
        title.id = 'skill-modal-title';
        dialog.appendChild(title);
        var form = document.createElement('div');
        form.className = 'skill-form';
        function skillField(labelText, control, hintText) {
          var label = document.createElement('label');
          label.appendChild(text('span', labelText));
          label.appendChild(control);
          if (hintText) label.appendChild(text('span', hintText, 'template-hint'));
          return label;
        }
        var nameInput = document.createElement('input');
        nameInput.id = 'skill-name';
        nameInput.maxLength = 80;
        nameInput.disabled = editing;
        nameInput.autocomplete = 'off';
        nameInput.value = editing ? detail.name : '';
        form.appendChild(skillField(t('skillName'), nameInput, t('skillNameHint')));
        var descriptionInput = document.createElement('input');
        descriptionInput.id = 'skill-description';
        descriptionInput.maxLength = 500;
        descriptionInput.value = editing ? detail.description : '';
        form.appendChild(skillField(t('skillDescription'), descriptionInput, t('skillDescriptionHint')));
        var whenInput = document.createElement('input');
        whenInput.id = 'skill-when-to-use';
        whenInput.maxLength = 500;
        whenInput.value = editing ? (detail.whenToUse || '') : '';
        form.appendChild(skillField(t('skillWhenToUse'), whenInput));
        var instructionsInput = document.createElement('textarea');
        instructionsInput.id = 'skill-instructions';
        instructionsInput.rows = 12;
        instructionsInput.maxLength = 200000;
        instructionsInput.value = editing ? detail.instructions : '';
        form.appendChild(skillField(t('skillInstructions'), instructionsInput, t('skillInstructionsHint')));
        var errorEl = text('p', '', 'form-error');
        errorEl.id = 'skill-form-error';
        errorEl.hidden = true;
        errorEl.setAttribute('role', 'alert');
        form.appendChild(errorEl);
        var actions = document.createElement('div');
        actions.className = 'modal-actions';
        var cancelButton = button(t('cancel'), 'ghost', function () { close(); });
        var saveButton = button(t('skillSave'), 'primary', function () { submit(); });
        saveButton.id = 'skill-save';
        actions.appendChild(cancelButton);
        actions.appendChild(saveButton);
        form.appendChild(actions);
        dialog.appendChild(form);
        var app = document.querySelector('.app');
        var returnFocus = document.activeElement;
        var closed = false;
        var saving = false;
        var lifecycle = { onKey: null, onRoute: null };
        function close() {
          if (closed) return;
          closed = true;
          document.removeEventListener('keydown', lifecycle.onKey);
          window.removeEventListener('hashchange', lifecycle.onRoute);
          window.removeEventListener('popstate', lifecycle.onRoute);
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (app) app.inert = false;
          if (returnFocus && document.body.contains(returnFocus)) returnFocus.focus();
        }
        function showError(message) {
          errorEl.textContent = message;
          errorEl.hidden = false;
        }
        function submit() {
          if (saving) return;
          errorEl.hidden = true;
          var name = nameInput.value.trim();
          var description = descriptionInput.value.trim();
          var instructions = instructionsInput.value.trim();
          var whenToUse = whenInput.value.trim();
          if (!editing && !templateKebab(name)) { showError(t('skillRequired')); return; }
          if (!description || !instructions) { showError(t('skillRequired')); return; }
          saving = true;
          saveButton.disabled = true;
          cancelButton.disabled = true;
          saveButton.textContent = t('working');
          var body = { description: description, whenToUse: whenToUse === '' ? null : whenToUse, instructions: instructions };
          var request = editing
            ? api(skillPath(detail.name), { method: 'PATCH', body: JSON.stringify(body) })
            : api('/v1/projects/' + enc(slug) + '/skills', { method: 'POST', body: JSON.stringify(Object.assign({ name: name }, body)) });
          request.then(function (saved) {
            saving = false;
            close();
            toast(t('skillSaved'));
            if (onSaved) onSaved(saved);
          }).catch(function (error) {
            saving = false;
            saveButton.disabled = false;
            cancelButton.disabled = false;
            saveButton.textContent = t('skillSave');
            showError(t('actionFailed') + ': ' + error.message);
          });
        }
        lifecycle.onKey = function (event) {
          if (event.key === 'Escape') { event.preventDefault(); close(); }
        };
        lifecycle.onRoute = function () { close(); };
        overlay.addEventListener('click', function (event) { if (event.target === overlay) close(); });
        dialog.addEventListener('keydown', function (event) { trapTab(event, dialog); });
        document.addEventListener('keydown', lifecycle.onKey);
        window.addEventListener('hashchange', lifecycle.onRoute);
        window.addEventListener('popstate', lifecycle.onRoute);
        document.body.appendChild(overlay);
        overlay.appendChild(dialog);
        if (app) app.inert = true;
        (editing ? descriptionInput : nameInput).focus();
      }
      if (existing && typeof existing.instructions !== 'string') {
        api(skillPath(existing.name)).then(function (detail) { build(detail, true); }).catch(function (error) {
          toast(t('actionFailed') + ': ' + error.message);
        });
        return;
      }
      build(existing, Boolean(existing));
    }

    function deleteSkillFlow(skill) {
      openSimpleConfirm({
        title: t('skillDeleteTitle'),
        body: t('skillDeleteBody').replace('{name}', skill.name),
        confirmLabel: t('deleteSkill'),
        danger: true,
        onConfirm: function () {
          return api(skillPath(skill.name), { method: 'DELETE' }).then(function () {
            toast(t('skillDeleted'));
            return refreshSkillsAndUI();
          });
        }
      });
    }

    function renderLibrary() {
      if (!dom.library) return;
      clear(dom.library);
      var head = document.createElement('div');
      head.className = 'skills-library-head';
      var heading = document.createElement('div');
      heading.className = 'skills-library-heading';
      heading.appendChild(text('h2', t('skillsLibrary')));
      heading.appendChild(text('p', t('skillsLibraryHint'), 'template-hint'));
      head.appendChild(heading);
      head.appendChild(button(t('addSkill'), 'ghost', function () {
        openSkillEditor(null, function () { refreshSkillsAndUI(); });
      }));
      dom.library.appendChild(head);

      function renderColumn(source) {
        var list = data.skills.filter(function (skill) { return skill.source === source; });
        var column = document.createElement('div');
        column.className = 'skills-column';
        column.setAttribute('data-source', source);
        column.appendChild(text('h3', t(source === 'project' ? 'projectSkills' : 'globalSkills') + ' (' + list.length + ')'));
        column.appendChild(text(
          'p',
          t(source === 'project' ? 'projectSkillsRoot' : 'globalSkillsRoot') + ': ' + (data.roots[source] || '-'),
          'skills-root'
        ));
        if (!list.length) {
          column.appendChild(text('p', t(source === 'project' ? 'noProjectSkills' : 'noGlobalSkills'), 'empty empty-compact'));
          return column;
        }
        list.forEach(function (skill) {
          var row = document.createElement('div');
          row.className = 'skill-row';
          row.setAttribute('data-skill', skill.name);
          var main = document.createElement('div');
          main.className = 'skill-row-main';
          var titleLine = document.createElement('div');
          titleLine.className = 'skill-row-head';
          titleLine.appendChild(text('strong', skill.name, 'skill-row-name'));
          titleLine.appendChild(text('span', skill.source === 'project' ? t('skillSourceProject') : t('skillSourceGlobal'), 'chip'));
          main.appendChild(titleLine);
          main.appendChild(text('p', skill.description, 'skill-row-desc'));
          if (skill.whenToUse) main.appendChild(text('p', skill.whenToUse, 'skill-row-desc'));
          row.appendChild(main);
          if (skill.editable) {
            var actions = document.createElement('div');
            actions.className = 'skill-row-actions';
            actions.appendChild(button(t('editSkill'), 'ghost mini', function () {
              openSkillEditor(skill, function () { refreshSkillsAndUI(); });
            }));
            actions.appendChild(button(t('deleteSkill'), 'ghost mini danger', function () { deleteSkillFlow(skill); }));
            row.appendChild(actions);
          }
          column.appendChild(row);
        });
        return column;
      }
      var grid = document.createElement('div');
      grid.className = 'skills-library-grid';
      grid.appendChild(renderColumn('project'));
      grid.appendChild(renderColumn('global'));
      dom.library.appendChild(grid);
    }

    loadAll();
  }
`;
