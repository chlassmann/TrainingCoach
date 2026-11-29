/** Trainingstagebuch V7.20.1 | Review-Fixes auf Basis V7.20.0 | 07.11.2026
 * Upgrade: ALLE frueheren .gs-Dateien durch diese Code.gs ersetzen.
 * WICHTIG: Die HTML-Konstanten TRAINING_HTML_V5, HISTORY_HTML_V53 und COACH_HTML_V64
 * (Abschnitt "UiAssets.gs" in V7.20.0) sind UNVERAENDERT und muessen als eigene Datei
 * UiAssets.gs im Projekt bleiben. Alle von den Oberflaechen aufgerufenen Funktionen
 * behalten ihre Namen.
 * Keine Setup- oder Migrationsfunktion noetig. Vorher Sheet, Trainerdatei und Projekt sichern.
 * Web-App danach als NEUE VERSION bereitstellen.
 * Aenderungen: siehe handoff.md (H1 bis H7, M1 bis M7, M9 Teil, M10, M11 Teil, M12, M14).
 * M3: zweistufiger Refresh (schnell/voll), ein Snapshot je Aufruf, Indexe statt Mehrfach-filter.
 */

// =================== Config.gs ===================

const V5 = Object.freeze({
  VERSION: '7.20.1',
  TZ: 'Europe/Berlin',
  FILE_NAME: 'Trainingstagebuch | Clean V5',
  VISIBLE_SHEETS: ['START','Datentracker','Datenvisualisierung','Wochenreport','Trainingsplan_Coach','Zielvorgaben','Trainingsfeedback','Datenqualitaet','QA_Systemtest','Linkpruefung','Konfiguration'],
  SYSTEM_SHEETS: ['Tagesdaten','Trainingssaetze','Trainingsstatus','ChartData','Trainer_Plan_Aenderungen'],
  COLORS: Object.freeze({navy:'#17365D',blue:'#D9EAF7',green:'#E2F0D9',orange:'#FCE4D6',red:'#F4CCCC',gray:'#E7E6E6',white:'#FFFFFF'})
});

const HEADERS_V5 = Object.freeze({
  Tagesdaten: ['Record_ID','Datum','Gewicht_kg','Uhrzeit','Protein_g','Kohlenhydrate_g','Fett_g','Ballaststoffe_g','Protein_Feedings','Saettigung','Schritte','Schlaf_h','Energie','Cardio_min','Cardio_Typ','Einheit','Ziel','Ernaehrungsaenderung','Notizen','Quelle','Datenstatus','Qualitaetsflags','Kalorien_kcal','Taille_cm','Brust_cm','Huefte_cm','Oberarm_cm','Oberschenkel_cm'],
  Trainingsplan_Coach: ['Plan_ID','Woche','Einheit','Wochentag','Einheitsname','Uebung_ID','Position','Muskelgruppe','Uebung','Saetze_SOLL','Wdh_SOLL','Gewicht_SOLL_kg','RIR_SOLL','Technik','Plan_Notiz','Aktiv','Qualitaetsflags','Planposition_ID'],
  Trainingssaetze: ['Record_ID','Datum','Woche','Einheit','Uebung_ID','Uebung','Muskelgruppe','Satz_Nr','Gewicht_kg','Wiederholungen','RIR','Notiz','Quelle','Datumstyp','Qualitaetsflags','Aktiv','Volumen_kg','Position','Planposition_ID'],
  Zielvorgaben: ['Woche','Gewicht_SOLL_kg','Kalorien_SOLL','Protein_SOLL_g','Kohlenhydrate_SOLL_g','Fett_SOLL_g','Ballaststoffe_SOLL_g','Feedings_SOLL','Saettigung_SOLL','Schritte_SOLL','Cardio_SOLL_min','Coach_Notizen'],
  Trainingsfeedback: ['Datum','Woche','Einheit','Schlaf_h','Stress','Trainingslust','Session_RIR','Regeneration','Bewertung','Quelle'],
  Datenqualitaet: ['Prioritaet','Typ','Datensatz','Feld','Originalwert','Behandlung'],
  Wochenreport: ['Woche','Von','Bis','Checkins','Gewicht_IST_kg','Gewicht_Delta_kg','Kalorien_IST','Protein_IST_g','Kohlenhydrate_IST_g','Fett_IST_g','Ballaststoffe_IST_g','Feedings_IST','Saettigung_IST','Schritte_IST','Schlaf_IST_h','Cardio_IST_min','Trainingssaetze_IST','Trainingsvolumen_kg','Gewichtstage','Makrotage','Datenqualitaet','Gewicht_SOLL_kg','Kalorien_SOLL','Protein_SOLL_g','Kohlenhydrate_SOLL_g','Fett_SOLL_g','Ballaststoffe_SOLL_g','Feedings_SOLL','Saettigung_SOLL','Schritte_SOLL','Cardio_SOLL_min'],
  Trainingsstatus: ['Woche','Einheit','Position','Plan_ID','Uebung','Saetze_SOLL','Saetze_erfasst','Status_Uebung','Status_Einheit','Letztes_Datum','Qualitaetsflags']
});

const DAILY_MEASURE_FORM_V711=Object.freeze([
  {title:'Taille (cm)',key:'Taille_cm',min:20,max:250},
  {title:'Brust (cm)',key:'Brust_cm',min:20,max:250},
  {title:'HÃ¼fte (cm)',key:'Huefte_cm',min:20,max:250},
  {title:'Oberarm (cm)',key:'Oberarm_cm',min:10,max:100},
  {title:'Oberschenkel (cm)',key:'Oberschenkel_cm',min:15,max:150}
]);

const SESSION_HEADERS_V51 = ['Session_ID','Woche','Einheit','Beginn','Ende','Status','Dauer_min','Anstrengung','Energie','Zufriedenheit','Feedback','Aktualisiert'];

const HISTORY_HEADERS_V52=['Woche','Trainingsplan','Ãbung','Ãbungs-ID','Position','Satz #','Gewicht (kg)','Wiederholungen','RIR','Datum','Session-ID','Quelle','Volumen (kg)','Tendenz','Î Volumen (%)'];

/** LAST_ROW (V7.20.1): einzige Quelle fuer die letzte vom Layout genutzte Zeile
 * (STARTS[6]=340, Position 13 = Zeile 364, zweite Gewichtszeile = 365). */
const ORIGINAL_SYNC_V77=Object.freeze({
  PROP:'ORIGINAL_SYNC_V77_TARGET_ID',HANDLER:'SYNC_ORIGINAL_SCHEDULED_V77',
  BASE:'Trainingsplan Template',
  STARTS:[50,98,146,195,244,292,340],
  LAST_ROW:365,
  WEEK_STRIDE:67,
  INPUT_OFFSETS:Object.freeze({muscle:0,exercise:4,sets:12,repsGoal:15,rir:19,technique:21,note:26,weight:29,repStart:32})
});

const CHECKIN_ARCHIVE_HEADERS_V711=Object.freeze([
 'Quelle_Datei_ID','Datum','Record_ID','Gewicht_kg','Uhrzeit','Kalorien_kcal',
 'Protein_g','Kohlenhydrate_g','Fett_g','Ballaststoffe_g','Protein_Feedings',
 'Saettigung','Schritte','Schlaf_h','Energie','Cardio_min','Cardio_Typ',
 'Einheit','Ziel','Ernaehrungsaenderung','Notizen',
 'Taille_cm','Brust_cm','Huefte_cm','Oberarm_cm','Oberschenkel_cm',
 'Quelle','Datenstatus','Qualitaetsflags'
]);

/** V7.20.1: Freitextspalten, die nie als Formel interpretiert werden duerfen. */
const TEXT_FIELDS_V7201=Object.freeze(['Notiz','Notizen','Bewertung','Feedback','Technik','Plan_Notiz','Muskelgruppe','Uebung','Einheitsname','Cardio_Typ','Ernaehrungsaenderung','Ziel','Coach_Notizen']);


// =================== System.gs ===================

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Trainingstagebuch')
    .addItem('Coach-Passphrase einrichten', 'COACH_SET_PASSPHRASE_V64')
    .addItem('Planverwaltung Ã¶ffnen', 'UI_PLAN_OPEN_V63')
    .addItem('Neue Ãbung hinzufÃ¼gen', 'UI_PLAN_ADD_V63')
    .addItem('Neue Einheit anlegen', 'UI_UNIT_ADD_V63')
    .addItem('Trainingswoche kopieren', 'UI_WEEK_COPY_V63')
    .addItem('AusgewÃ¤hlte Ãbung deaktivieren', 'UI_PLAN_DISABLE_V63')
    .addItem('Planzeilen prÃ¼fen und IDs ergÃ¤nzen', 'UI_PLAN_CHECK_V63')
    .addItem('NÃ¤chste Trainingswoche prÃ¼fen', 'CHECK_NEXT_WEEK_V76')
    .addSeparator()
    .addItem('Sessions Ã¶ffnen', 'UI_SESSION_OPEN_V63')
    .addItem('AusgewÃ¤hlte Session wieder Ã¶ffnen', 'UI_SESSION_REOPEN_V63')
    .addItem('AusgewÃ¤hlte Session verschieben', 'UI_SESSION_MOVE_V63')
    .addSeparator()
    .addItem('Berichte jetzt aktualisieren', 'REFRESH_REPORTS_NOW_V54')
    .addItem('Betriebsdiagnose', 'AUDIT_RUNTIME_V6')
    .addItem('Wartungs- und Synchronisationsstatus', 'CHECK_WARTUNG_V718')
    .addItem('Web-App-Link registrieren', 'REGISTER_WEBAPP_V5')
    .addItem('START-Links aktualisieren', 'UPDATE_START_LINKS_V70')
    .addSeparator()
    .addItem('Trainerdatei verbinden (Originalformat)', 'SYNC_ORIGINAL_SETUP_V77')
    .addItem('Originalvorlage jetzt abgleichen', 'SYNC_ORIGINAL_NOW_V77')
    .addItem('Originalvorlage komplett neu synchronisieren', 'SYNC_ORIGINAL_FORCE_V79')
    .addItem('Originalvorlage: Status prÃ¼fen', 'SYNC_ORIGINAL_STATUS_V77')
    .addItem('Trainerdatei trennen', 'SYNC_ORIGINAL_STOP_UI_V7201')
    .addItem('TrainerÃ¤nderungen rÃ¼cksynchronisieren aktivieren', 'ENABLE_TRAINER_BACKSYNC_V714')
    .addItem('TrainerÃ¤nderungen jetzt einlesen', 'TRAINER_PLAN_BACKSYNC_NOW_V714')
    .addItem('Trainer-Istwerte jetzt einlesen (Woche)', 'TRAINER_ISTWERTE_JETZT_EINLESEN_V719')
    .addItem('Trainer-Istwerte: Konflikte und Status', 'CHECK_TRAINER_ISTWERTE_V719')
    .addItem('RÃ¼cksynchronisierung prÃ¼fen', 'CHECK_TRAINER_BACKSYNC_V714')
    .addItem('Trainerdatei: BlÃ¤tter und PlÃ¤ne prÃ¼fen', 'VERIFY_TRAINER_LAYOUT_V715')
    .addItem('Wiederholungen als Text prÃ¼fen und reparieren', 'REPARIERE_WIEDERHOLUNGEN_TEXT_V717')
    .addItem('Aktualisierung bei neuen EintrÃ¤gen aktivieren', 'ENABLE_EVENT_UPDATES_V713')
    .addItem('Ausstehende Ãnderungen jetzt verarbeiten', 'PROCESS_CHANGE_EVENTS_V713')
    .addItem('Ereignis-Synchronisierung prÃ¼fen', 'CHECK_EVENT_UPDATES_V713')
    .addItem('Tages-Check-in um KÃ¶rpermaÃe erweitern', 'UPDATE_DAILY_CHECKIN_V711')
    .addItem('Formular-Verbindung prÃ¼fen', 'CHECK_FORM_CONNECTIONS_V7121')
    .addItem('Tages-Check-in-Formular verbinden', 'CONNECT_DAILY_FORM_V7121')
    .addItem('Trainingsfeedback-Formular verbinden', 'CONNECT_FEEDBACK_FORM_V7121')
    .addItem('Formular-Einheiten synchronisieren', 'SYNC_FORM_UNITS_V65')
    .addItem('Automatische Formularpflege aktivieren', 'ENABLE_FORM_SYNC_V712')
    .addItem('Systemtabs anzeigen', 'SYSTEMTABS_ANZEIGEN_V5')
    .addItem('Systemtabs ausblenden', 'SYSTEMTABS_AUSBLENDEN_V5')
    .addSeparator()
    .addItem('Neue Person einrichten (nur leere Datei)', 'SETUP_NEW_PERSON_V6')
    .addToUi();
}

/** V7.20.1 (H2): Administrative Funktionen nur aus dem Tabellenmenue.
 * Aus der Web-App (google.script.run) steht kein Spreadsheet-UI zur Verfuegung. */
function requireMenuContextV7201_() {
  try { SpreadsheetApp.getUi(); }
  catch (e) { throw new Error('Diese Funktion ist nur aus dem TabellenmenÃ¼ ausfÃ¼hrbar.'); }
}

/** V7.20.1 (H4): Formelinjektion verhindern. Fuehrendes = + - @ wird neutralisiert. */
function safeTextV5_(v) { const s=String(v==null?'':v); return /^[=+\-@]/.test(s)?'\u200B'+s:s; }

function cellV7201_(key,value) {
  return (typeof value==='string'&&TEXT_FIELDS_V7201.indexOf(key)>=0)?safeTextV5_(value):value;
}

function REGISTER_WEBAPP_V5() {
  requireMenuContextV7201_();
  return withLockV5_(function(){
    const ss = installedSpreadsheetV5_();
    const url = ScriptApp.getService().getUrl();
    if (!url) throw new Error('Die Web-App ist noch nicht bereitgestellt. Zuerst Bereitstellen > Neue Bereitstellung > Web-App ausfÃ¼hren.');
    setConfigV5_(ss,'WebApp_URL',url);
    UPDATE_START_LINKS_V70_INTERNAL_(ss);
    buildLinksV5_(ss);
    return AUDIT_RUNTIME_V6();
  });
}

function SYSTEMTABS_ANZEIGEN_V5() { V5.SYSTEM_SHEETS.forEach(function(n){const s=installedSpreadsheetV5_().getSheetByName(n);if(s)s.showSheet();}); }

function SYSTEMTABS_AUSBLENDEN_V5() { hideSystemV5_(installedSpreadsheetV5_()); }

function doGet(e) {
  const view = e && e.parameter && e.parameter.view;
  const isHistory = view === 'history';
  const isCoach = view === 'coach';
  const html=isCoach ? COACH_HTML_V64 : (isHistory ? HISTORY_HTML_V53 : TRAINING_HTML_V5);
  const openCharts=isHistory && e.parameter.tab==='charts';
  const routedHtml=openCharts ? html.replace('</body>','<script>window.addEventListener("load",function(){var b=document.getElementById("tab-charts");if(b)b.click();});</script></body>') : html;
  return HtmlService.createHtmlOutput(routedHtml)
    .setTitle(isCoach ? 'Coach Â· Trainingsplanung' : (isHistory ? 'Trainingshistorie & Visualisierung' : 'Training erfassen'))
    .addMetaTag('viewport','width=device-width,initial-scale=1');
}

function ensureDailyColumnsV711_(ss){
  const sheet=requireSheetV5_(ss,'Tagesdaten');
  const expected=['Kalorien_kcal'].concat(DAILY_MEASURE_FORM_V711.map(x=>x.key));
  const existing=headersV5_(sheet);
  let added=0;
  expected.forEach(function(key){
    if(existing.indexOf(key)!==-1)return;
    const col=sheet.getLastColumn()+1;
    sheet.getRange(1,col).setValue(key);
    existing.push(key);added++;
  });
  return added;
}

function UPDATE_DAILY_CHECKIN_V711(){
  const ss=installedSpreadsheetV5_();
  const addedColumns=ensureDailyColumnsV711_(ss);
  const connected=resolveExistingFormV7121_(ss,formSpecsV7121_()[0]);
  if(!connected.form)throw new Error('Das bestehende Tages-Check-in-Formular ist nicht erreichbar. Bitte im MenÃ¼ âTages-Check-in-Formular verbindenâ den Bearbeitungslink hinterlegen.');
  const formId=connected.id,form=connected.form;
  const existing=new Set(form.getItems().map(x=>x.getTitle()));
  const fields=[{title:'Kalorien (kcal)',min:0,max:15000}].concat(DAILY_MEASURE_FORM_V711);
  let addedItems=0;
  fields.forEach(function(field){
    if(existing.has(field.title))return;
    addNumberV5_(form,field.title,field.min,field.max,false);
    addedItems++;
  });
  const result={formId:formId,addedFormFields:addedItems,addedSheetColumns:addedColumns,
    note:'Bestehender Formular-Link und Antworten bleiben erhalten. Fehlende Werte bleiben leer.'};
  Logger.log(JSON.stringify(result));return result;
}

/** M3 (V7.20.1): Zweistufiger Refresh.
 * full=false (ereignisgesteuert): Wochenreport, Trainingsstatus, Datentracker, Historie.
 * full=true (manuell oder Diagramme aelter als 24 h): zusaetzlich Sheets-Diagramme und
 * Spaltenbreiten. Jede Quelltabelle wird genau einmal gelesen. */
function refreshInternalV5_(ss,full) {
  const daily=readObjectsV5_(ss,'Tagesdaten'), plan=readObjectsV5_(ss,'Trainingsplan_Coach'), sets=readObjectsV5_(ss,'Trainingssaetze'), goals=readObjectsV5_(ss,'Zielvorgaben');
  const sessions=ss.getSheetByName('Trainingssessions')?readObjectsV5_(ss,'Trainingssessions'):[];
  const idx=setIndexV7203_(sets);
  const maxWeek=Math.max(1,...plan.map(function(p){return Number(p.Woche)||0;}));
  const weekly=weeklyReportV5_(daily,sets,goals,getConfigV5_(ss,'Startdatum'),maxWeek);
  writeObjectsV5_(ss,'Wochenreport',HEADERS_V5.Wochenreport,weekly,['Von','Bis']);
  const status=[];for(let w=1;w<=maxWeek;w++)Array.prototype.push.apply(status,statusForWeekV5_(plan,sets,w,sessions,idx));
  writeObjectsV5_(ss,'Trainingsstatus',HEADERS_V5.Trainingsstatus,status,['Letztes_Datum']);
  buildDatentrackerV5_(ss,daily,weekly,status,plan);
  if(full)buildVisualsV5_(ss,weekly,daily);
  // START is a persistent navigation page; never rebuild it during report refresh.
  formatTablesV5_(ss,!!full);
  buildHistoryV52_(ss,sets);
  setConfigV5_(ss,'Letzte_Aktualisierung',new Date());
  if(full)PropertiesService.getScriptProperties().setProperty('V7203_CHARTS_AT',String(Date.now()));
  SpreadsheetApp.flush();
}

/** Diagramme gelten nach 24 Stunden als veraltet (oder wenn noch nie gebaut). */
function chartsStaleV7203_() {
  const at=Number(PropertiesService.getScriptProperties().getProperty('V7203_CHARTS_AT')||0);
  return !(at>0)||Date.now()-at>24*3600*1000;
}

/** Index der Saetze: einmal O(S) aufbauen, danach O(1) je Uebung statt O(S).
 * Die Schluessel bilden exakt die bisherigen Vergleiche nach (byEx getrimmt wie in
 * previousRoundV5_, byWeekUnit ungetrimmt wie in statusForWeekV5_/exerciseStateV5_). */
function setIndexV7203_(sets) {
  const byEx=new Map(),byWeekUnit=new Map();
  (sets||[]).forEach(function(s){
    const k1=String(s.Einheit).trim()+'|'+String(s.Uebung_ID).trim();
    const k2=Number(s.Woche)+'|'+String(s.Einheit);
    let a=byEx.get(k1);if(!a){a=[];byEx.set(k1,a);}a.push(s);
    let b=byWeekUnit.get(k2);if(!b){b=[];byWeekUnit.set(k2,b);}b.push(s);
  });
  return {byEx:byEx,byWeekUnit:byWeekUnit};
}

/** Ein Lesevorgang je Aufruf: Plan, Saetze, Sessions und Index. Nach Schreibzugriffen neu erzeugen. */
function readSnapshotV7203_(ss) {
  const plan=readObjectsV5_(ss,'Trainingsplan_Coach'),sets=readObjectsV5_(ss,'Trainingssaetze');
  const sessions=ss.getSheetByName('Trainingssessions')?readObjectsV5_(ss,'Trainingssessions'):[];
  return {plan:plan,sets:sets,sessions:sessions,idx:setIndexV7203_(sets)};
}

/** H6 (V7.20.1): Kalorien ueber v5Number_ (leere Zellen sind '' und nicht null). */
function weeklyReportV5_(daily,sets,goals,startDate,maxWeeks) {
  const gm={};goals.forEach(function(g){gm[Number(g.Woche)]=g;});const out=[];let prev=null;
  for(let w=1;w<=maxWeeks;w++){const from=addDaysV5_(startDate,(w-1)*7),to=addDaysV5_(from,6);const d=daily.filter(function(r){return weekForDateV5_(r.Datum,startDate)===w;}),s=sets.filter(function(r){return Number(r.Woche)===w&&v5Bool_(r.Aktiv);}),g=gm[w]||{};const weight=meanV5_(d.map(function(x){return x.Gewicht_kg;})),cal=meanV5_(d.map(function(x){return wellnessCalV69_(x);}));const volume=sumV5_(s.map(function(x){const stored=v5Number_(x.Volumen_kg),kg=v5Number_(x.Gewicht_kg),rp=v5Number_(x.Wiederholungen);return stored!=null?stored:(kg!=null&&rp!=null?kg*rp:null);}));const flags=d.concat(s).map(function(x){return String(x.Qualitaetsflags||'');}).filter(Boolean);out.push({Woche:w,Von:from,Bis:to,Checkins:new Set(d.map(function(x){return v5Iso_(x.Datum);})).size,Gewicht_IST_kg:v5Round_(weight,2),Gewicht_Delta_kg:weight!=null&&prev!=null?v5Round_(weight-prev,2):null,Kalorien_IST:v5Round_(cal,0),Protein_IST_g:v5Round_(meanV5_(d.map(function(x){return x.Protein_g;})),1),Kohlenhydrate_IST_g:v5Round_(meanV5_(d.map(function(x){return x.Kohlenhydrate_g;})),1),Fett_IST_g:v5Round_(meanV5_(d.map(function(x){return x.Fett_g;})),1),Ballaststoffe_IST_g:v5Round_(meanV5_(d.map(function(x){return x.Ballaststoffe_g;})),1),Feedings_IST:v5Round_(meanV5_(d.map(function(x){return x.Protein_Feedings;})),1),Saettigung_IST:v5Round_(meanV5_(d.map(function(x){return x.Saettigung;})),1),Schritte_IST:v5Round_(meanV5_(d.map(function(x){return x.Schritte;})),0),Schlaf_IST_h:v5Round_(meanV5_(d.map(function(x){return x.Schlaf_h;})),1),Cardio_IST_min:v5Round_(sumV5_(d.map(function(x){return x.Cardio_min;})),0),Trainingssaetze_IST:s.length,Trainingsvolumen_kg:v5Round_(volume,1),Gewichtstage:d.filter(function(x){return v5Number_(x.Gewicht_kg)!=null;}).length,Makrotage:d.filter(function(x){return caloriesV5_(x.Protein_g,x.Kohlenhydrate_g,x.Fett_g)!=null;}).length,Datenqualitaet:[...new Set(flags)].join(' | ').slice(0,45000),Gewicht_SOLL_kg:v5Number_(g.Gewicht_SOLL_kg),Kalorien_SOLL:v5Number_(g.Kalorien_SOLL),Protein_SOLL_g:v5Number_(g.Protein_SOLL_g),Kohlenhydrate_SOLL_g:v5Number_(g.Kohlenhydrate_SOLL_g),Fett_SOLL_g:v5Number_(g.Fett_SOLL_g),Ballaststoffe_SOLL_g:v5Number_(g.Ballaststoffe_SOLL_g),Feedings_SOLL:v5Number_(g.Feedings_SOLL),Saettigung_SOLL:v5Number_(g.Saettigung_SOLL),Schritte_SOLL:v5Number_(g.Schritte_SOLL),Cardio_SOLL_min:v5Number_(g.Cardio_SOLL_min)});if(weight!=null)prev=weight;}
  return out;
}

/** M2 (V7.20.1): Startdatum einmalig lesen statt je Tageszeile. */
function buildDatentrackerV5_(ss,daily,weekly,status,planIn) {
  const startDate=getConfigV5_(ss,'Startdatum');
  const sh=requireSheetV5_(ss,'Datentracker');resetSheetV5_(sh,140,16);const week=activeWeekV5_(ss,planIn||readObjectsV5_(ss,'Trainingsplan_Coach')),cur=weekly.find(function(x){return Number(x.Woche)===week;})||{},cs=status.filter(function(x){return Number(x.Woche)===week;}),done=[...new Set(cs.map(function(x){return x.Einheit;}))].filter(function(u){const r=cs.filter(function(x){return x.Einheit===u;});return r.length&&r.every(function(x){return x.Status_Uebung==='ABGESCHLOSSEN';});}).length;
  sh.getRange('A1').setValue('Datentracker | Coach').setFontSize(18).setFontWeight('bold').setFontColor(V5.COLORS.navy);sh.getRange('A2').setValue('Aktualisiert: '+Utilities.formatDate(new Date(),V5.TZ,'dd.MM.yyyy HH:mm')+' Â· Woche '+week).setFontColor('#666666');
  const h=['Kennzahl','SOLL','IST','Abweichung','Einheit','Datenbasis','Status'];sh.getRange(4,1,1,h.length).setValues([h]);styleHeaderV5_(sh.getRange(4,1,1,h.length));function diff(a,t){a=v5Number_(a);t=v5Number_(t);return a==null||t==null?null:v5Round_(a-t,2);}function st(a,t,tol){a=v5Number_(a);t=v5Number_(t);if(a==null)return'FEHLT';if(t==null)return'INFO';return Math.abs(a-t)<=tol?'OK':'PRUEFEN';}
  const rows=[['Gewicht',cur.Gewicht_SOLL_kg,cur.Gewicht_IST_kg,diff(cur.Gewicht_IST_kg,cur.Gewicht_SOLL_kg),'kg',(cur.Gewichtstage||0)+' Messtage',st(cur.Gewicht_IST_kg,cur.Gewicht_SOLL_kg,.5)],['Kalorien',cur.Kalorien_SOLL,cur.Kalorien_IST,diff(cur.Kalorien_IST,cur.Kalorien_SOLL),'kcal/Tag',(cur.Makrotage||0)+' Makrotage',st(cur.Kalorien_IST,cur.Kalorien_SOLL,150)],['Protein',cur.Protein_SOLL_g,cur.Protein_IST_g,diff(cur.Protein_IST_g,cur.Protein_SOLL_g),'g/Tag',(cur.Makrotage||0)+' Makrotage',st(cur.Protein_IST_g,cur.Protein_SOLL_g,10)],['Kohlenhydrate',cur.Kohlenhydrate_SOLL_g,cur.Kohlenhydrate_IST_g,diff(cur.Kohlenhydrate_IST_g,cur.Kohlenhydrate_SOLL_g),'g/Tag',(cur.Makrotage||0)+' Makrotage',st(cur.Kohlenhydrate_IST_g,cur.Kohlenhydrate_SOLL_g,25)],['Fett',cur.Fett_SOLL_g,cur.Fett_IST_g,diff(cur.Fett_IST_g,cur.Fett_SOLL_g),'g/Tag',(cur.Makrotage||0)+' Makrotage',st(cur.Fett_IST_g,cur.Fett_SOLL_g,10)],['Schritte',cur.Schritte_SOLL,cur.Schritte_IST,diff(cur.Schritte_IST,cur.Schritte_SOLL),'pro Tag',cur.Checkins+' Check-ins',st(cur.Schritte_IST,cur.Schritte_SOLL,1500)],['Schlaf','',cur.Schlaf_IST_h,'','h/Tag',cur.Checkins+' Check-ins',cur.Schlaf_IST_h==null?'FEHLT':'INFO'],['Cardio',cur.Cardio_SOLL_min,cur.Cardio_IST_min,diff(cur.Cardio_IST_min,cur.Cardio_SOLL_min),'min/Woche',cur.Checkins+' Check-ins',st(cur.Cardio_IST_min,cur.Cardio_SOLL_min,15)],['Check-ins',7,cur.Checkins,(cur.Checkins||0)-7,'Tage','Kalenderwoche',(cur.Checkins||0)>=5?'OK':'PRUEFEN'],['Trainingsplaene',4,done,done-4,'Einheiten','A-D',done===4?'OK':'OFFEN'],['Trainingsvolumen','',cur.Trainingsvolumen_kg,'','kg',cur.Trainingssaetze_IST+' SÃ¤tze',cur.Trainingsvolumen_kg==null?'FEHLT':'INFO']];sh.getRange(5,1,rows.length,h.length).setValues(rows.map(function(r){return r.map(blankV5_);}));sh.getRange(5,2,rows.length,3).setNumberFormat('0.0');rows.forEach(function(r,i){sh.getRange(5+i,7).setBackground(r[6]==='OK'?V5.COLORS.green:(r[6]==='INFO'||r[6]==='OFFEN'?V5.COLORS.orange:V5.COLORS.red)).setFontWeight('bold');});
  const dh=['Datum','Woche','Gewicht kg','Kalorien kcal','Protein g','Kohlenhydrate g','Fett g','Ballaststoffe g','Feedings','Saettigung','Schritte','Schlaf h','Cardio min','Einheit','Energie','Qualitaet'],sr=22;sh.getRange(sr,1,1,dh.length).setValues([dh]);styleHeaderV5_(sh.getRange(sr,1,1,dh.length));const dr=daily.slice().sort(function(a,b){return v5Date_(b.Datum)-v5Date_(a.Datum);}).map(function(d){return [v5Date_(d.Datum),weekForDateV5_(d.Datum,startDate),d.Gewicht_kg,d.Kalorien_kcal,d.Protein_g,d.Kohlenhydrate_g,d.Fett_g,d.Ballaststoffe_g,d.Protein_Feedings,d.Saettigung,d.Schritte,d.Schlaf_h,d.Cardio_min,d.Einheit,d.Energie,d.Qualitaetsflags].map(blankV5_);});if(dr.length)sh.getRange(sr+1,1,dr.length,dh.length).setValues(dr);sh.getRange(sr+1,1,Math.max(1,dr.length),1).setNumberFormat('dd.MM.yyyy');sh.getRange(sr+1,3,Math.max(1,dr.length),1).setNumberFormat('0.00');sh.getRange(sr+1,4,Math.max(1,dr.length),1).setNumberFormat('0');sh.getRange(sr+1,5,Math.max(1,dr.length),6).setNumberFormat('0.0');sh.getRange(sr+1,11,Math.max(1,dr.length),1).setNumberFormat('0');sh.getRange(sr+1,12,Math.max(1,dr.length),2).setNumberFormat('0.0');sh.setFrozenRows(sr);sh.setColumnWidths(1,dh.length,105);sh.setColumnWidth(16,260);if(dr.length)sh.getRange(sr,1,dr.length+1,dh.length).createFilter();
}

function buildVisualsV5_(ss,weekly,dailyIn) {
  const daily=dailyIn||readObjectsV5_(ss,'Tagesdaten');
  const data=requireSheetV5_(ss,'ChartData'),sh=requireSheetV5_(ss,'Datenvisualisierung');
  if(data.isSheetHidden())data.showSheet();
  resetSheetV5_(data,Math.max(80,daily.length+5,weekly.length+5),110);resetSheetV5_(sh,250,18);
  sh.getRange('A1').setValue('Datenvisualisierung | Coach').setFontSize(18).setFontWeight('bold').setFontColor(V5.COLORS.navy);
  sh.getRange('A2').setValue('Diagramme zeigen nur tatsÃ¤chlich erfasste ZeitrÃ¤ume. Gewichte: 0,00 kg.').setFontColor('#666666');
  const originals=[
    ['GewichtsverÃ¤nderung pro Woche','Gewicht_Delta_kg',null,Charts.ChartType.COLUMN,'kg','0.00'],
    ['Schritte im Wochenschnitt','Schritte_IST','Schritte_SOLL',Charts.ChartType.COLUMN,'Schritte','0'],
    ['Kalorienaufnahme','Kalorien_IST','Kalorien_SOLL',Charts.ChartType.LINE,'kcal','0'],
    ['Proteinaufnahme','Protein_IST_g','Protein_SOLL_g',Charts.ChartType.LINE,'g','0.0'],
    ['Kohlenhydrataufnahme','Kohlenhydrate_IST_g','Kohlenhydrate_SOLL_g',Charts.ChartType.LINE,'g','0.0'],
    ['Fettaufnahme','Fett_IST_g','Fett_SOLL_g',Charts.ChartType.LINE,'g','0.0'],
    ['Protein-Feedings','Feedings_IST','Feedings_SOLL',Charts.ChartType.COLUMN,'Anzahl','0.0'],
    ['SÃ¤ttigung im Wochenschnitt','Saettigung_IST','Saettigung_SOLL',Charts.ChartType.COLUMN,'Skala','0.0'],
    ['KÃ¶rpergewicht','Gewicht_IST_kg','Gewicht_SOLL_kg',Charts.ChartType.LINE,'kg','0.00'],
    ['Schlaf im Wochenschnitt','Schlaf_IST_h',null,Charts.ChartType.LINE,'h','0.0'],
    ['Trainingsvolumen','Trainingsvolumen_kg',null,Charts.ChartType.COLUMN,'kg','0.0'],
    ['Ballaststoffe','Ballaststoffe_IST_g','Ballaststoffe_SOLL_g',Charts.ChartType.LINE,'g','0.0'],
    ['Cardio','Cardio_IST_min','Cardio_SOLL_min',Charts.ChartType.COLUMN,'Min.','0']
  ];
  let col=1,chartNumber=0;
  originals.forEach(function(spec){
    const observed=weekly.map(function(r){return {week:r.Woche,actual:v5Number_(r[spec[1]]),target:spec[2]?v5Number_(r[spec[2]]):null};})
      .filter(function(x){return x.actual!==null && isFinite(x.actual) && x.week;});
    if(!observed.length)return;
    const n=spec[2]?3:2;
    data.getRange(1,col,1,n).setValues([n===3?['Woche','IST','SOLL']:['Woche','IST']]);
    const rows=observed.map(function(x){return n===3?['W'+x.week,x.actual,blankV5_(x.target)]:['W'+x.week,x.actual];});
    data.getRange(2,col,rows.length,n).setValues(rows);
    data.getRange(2,col+1,rows.length,n-1).setNumberFormat(spec[5]);
    const range=data.getRange(1,col,rows.length+1,n);
    const builder=sh.newChart().setChartType(spec[3]).addRange(range).setNumHeaders(1)
      .setHiddenDimensionStrategy(Charts.ChartHiddenDimensionStrategy.SHOW_BOTH)
      .setPosition(4+Math.floor(chartNumber/2)*18,1+(chartNumber%2)*8,0,0)
      .setOption('title',spec[0]).setOption('legend',{position:spec[2]?'bottom':'none'})
      .setOption('width',590).setOption('height',300);
    if(spec[5]==='0.00')builder.setOption('vAxis',{format:'0.00'});
    sh.insertChart(builder.build());
    col+=n+1;chartNumber++;
  });
  const extras=[['Gewicht tÃ¤glich','Gewicht_kg','kg','0.00'],['Kalorien tÃ¤glich','Kalorien_kcal','kcal','0'],['Protein tÃ¤glich','Protein_g','g','0.0'],['Kohlenhydrate tÃ¤glich','Kohlenhydrate_g','g','0.0'],['Fett tÃ¤glich','Fett_g','g','0.0'],['Schritte tÃ¤glich','Schritte','Schritte','0'],['Schlaf tÃ¤glich','Schlaf_h','h','0.0'],['Ballaststoffe tÃ¤glich','Ballaststoffe_g','g','0.0'],['Protein-Feedings tÃ¤glich','Protein_Feedings','Anzahl','0.0'],['SÃ¤ttigung tÃ¤glich','Saettigung','Skala','0.0'],['Cardio tÃ¤glich','Cardio_min','Min.','0']];
  extras.forEach(function(spec){
    const observed=daily.map(function(r){return {date:v5Date_(r.Datum),value:spec[1]==='Kalorien_kcal'?(v5Number_(r.Kalorien_kcal)!=null?v5Number_(r.Kalorien_kcal):caloriesV5_(r.Protein_g,r.Kohlenhydrate_g,r.Fett_g)):v5Number_(r[spec[1]])};})
      .filter(function(x){return x.date && x.value!==null && isFinite(x.value);}).sort(function(a,b){return a.date-b.date;});
    if(!observed.length)return;
    data.getRange(1,col,1,2).setValues([['Datum','IST']]);
    data.getRange(2,col,observed.length,2).setValues(observed.map(function(x){return [x.date,x.value];}));
    data.getRange(2,col,observed.length,1).setNumberFormat('dd.MM.yyyy');
    data.getRange(2,col+1,observed.length,1).setNumberFormat(spec[3]);
    const builder=sh.newChart().setChartType(Charts.ChartType.LINE).addRange(data.getRange(1,col,observed.length+1,2)).setNumHeaders(1)
      .setHiddenDimensionStrategy(Charts.ChartHiddenDimensionStrategy.SHOW_BOTH)
      .setPosition(4+Math.floor(chartNumber/2)*18,1+(chartNumber%2)*8,0,0)
      .setOption('title',spec[0]).setOption('legend',{position:'none'}).setOption('width',590).setOption('height',300);
    if(spec[3]==='0.00')builder.setOption('vAxis',{format:'0.00'});
    sh.insertChart(builder.build());col+=3;chartNumber++;
  });
  data.hideSheet();
}

function buildStartV5_(ss) { UPDATE_START_LINKS_V70_INTERNAL_(ss); }

function UPDATE_START_LINKS_V70() {
  return withLockV5_(function(){
    const ss=installedSpreadsheetV5_();
    return UPDATE_START_LINKS_V70_INTERNAL_(ss);
  });
}

function UPDATE_START_LINKS_V70_INTERNAL_(ss) {
  const sh=requireSheetV5_(ss,'START');
  const props=PropertiesService.getScriptProperties();
  let web=String(getConfigV5_(ss,'WebApp_URL')||'').trim();
  if(!web){try{web=String(ScriptApp.getService().getUrl()||'').trim();}catch(e){web='';}}
  const base=web?web.replace(/([?&])view=[^&#]*/g,'$1').replace(/[?&]$/,''):'';
  const route=(view,tab)=>!base?'':base+(base.indexOf('?')>=0?'&':'?')+'view='+view+(tab?'&tab='+tab:'');
  function formLink(idKey){
    const id=props.getProperty(idKey);
    if(!id)return '';
    try{return FormApp.openById(id).getPublishedUrl()||'';}catch(e){return '';}
  }
  function sheetLink(name){const target=ss.getSheetByName(name);return target?ss.getUrl()+'#gid='+target.getSheetId():'';}
  const links=[
    ['Training erfassen',base],
    ['Trainingshistorie (Web-App)',route('history')],
    ['Visualisierung (Web-App)',route('history','charts')],
    ['Coach-Verwaltung (Web-App)',route('coach')],
    ['Tages-Check-in (Formular)',formLink('V5_DAILY_FORM_ID')],
    ['Trainingsfeedback (Formular)',formLink('V5_FEEDBACK_FORM_ID')],
    ['Datentracker (Coach)',sheetLink('Datentracker')],
    ['Datenvisualisierung (Sheets)',sheetLink('Datenvisualisierung')],
    ['Trainingsplan bearbeiten (Sheets)',sheetLink('Trainingsplan_Coach')],
    ['ErnÃ¤hrungsziele (Sheets)',sheetLink('Zielvorgaben')],
    ['Wochenreport',sheetLink('Wochenreport')],
    ['Trainingshistorie (Sheets)',sheetLink('Trainingshistorie')],
    ['Systemtest',sheetLink('QA_Systemtest')]
  ];
  // Only A1:B16 is managed. Cells outside this area remain untouched.
  const title='Trainingstagebuch | Start';
  if(sh.getRange('A1').getValue()!==title)sh.getRange('A1').setValue(title);
  sh.getRange('A1').setFontSize(20).setFontWeight('bold').setFontColor(V5.COLORS.navy);
  if(sh.getRange('A3').getValue()!=='Funktion')sh.getRange('A3').setValue('Funktion');
  if(sh.getRange('B3').getValue()!=='Link')sh.getRange('B3').setValue('Link');
  sh.getRange('A3:B3').setFontWeight('bold').setBackground('#17365d').setFontColor('#ffffff');
  links.forEach(function(item,i){
    const row=i+4,cell=sh.getRange(row,2),label=sh.getRange(row,1);
    if(label.getValue()!==item[0])label.setValue(item[0]);
    if(item[1]){
      const old=cell.getRichTextValue();
      if(!old || old.getText()!=='Ãffnen' || old.getLinkUrl()!==item[1]){
        cell.setRichTextValue(SpreadsheetApp.newRichTextValue().setText('Ãffnen').setLinkUrl(item[1]).build());
      }
      cell.setFontColor('#1155cc').setFontWeight('bold');
    }else if(cell.getDisplayValue()!=='Noch nicht verfÃ¼gbar'){
      cell.setValue('Noch nicht verfÃ¼gbar').setFontWeight('normal').setFontColor('#7b8794');
    }
  });
  if(sh.getColumnWidth(1)<260)sh.setColumnWidth(1,290);
  if(sh.getColumnWidth(2)<250)sh.setColumnWidth(2,430);
  return {status:'OK',links:links.filter(x=>x[1]).length,gesamt:links.length,webAppVorhanden:!!base};
}

function buildLinksV5_(ss) {
  const sh=requireSheetV5_(ss,'Linkpruefung');
  function safeLink(spec){
    const found=resolveExistingFormV7121_(ss,spec);
    if(!found.form)return '';
    try{return found.form.getPublishedUrl()||'';}catch(e){return '';}
  }
  const specs=formSpecsV7121_();
  const items=[['Training Web-App',getConfigV5_(ss,'WebApp_URL')],
    ['Tages-Check-in',safeLink(specs[0])],['Trainingsfeedback',safeLink(specs[1])],['Datenbasis',ss.getUrl()]];
  writeObjectsV5_(ss,'Linkpruefung',['Objekt','URL','Status'],items.map(function(x){return {Objekt:x[0],URL:x[1],Status:x[1]?'PASS':'OFFEN'};}),[]);
}

function createFormsV5_(ss) { const daily=FormApp.create('Trainingstagebuch | Tages-Check-in',true);daily.setDescription('Mobile Erfassung. Leere optionale Felder bleiben leer.').setConfirmationMessage('Check-in gespeichert.');daily.addDateItem().setTitle('Datum').setRequired(true);addNumberV5_(daily,'Gewicht (kg)',30,300,false);daily.addTextItem().setTitle('Uhrzeit der Einwaage (HH:MM)').setRequired(false).setValidation(FormApp.createTextValidation().setHelpText('Format HH:MM').requireTextMatchesPattern('^([01]?[0-9]|2[0-3]):[0-5][0-9]$').build());addNumberV5_(daily,'Protein (g)',0,500,false);addNumberV5_(daily,'Kohlenhydrate (g)',0,1000,false);addNumberV5_(daily,'Fett (g)',0,500,false);addNumberV5_(daily,'Ballaststoffe (g)',0,200,false);addNumberV5_(daily,'Protein-Feedings',0,10,false);daily.addScaleItem().setTitle('SÃ¤ttigung (1-5)').setBounds(1,5).setLabels('niedrig','hoch').setRequired(false);addNumberV5_(daily,'Schritte',0,100000,false);addNumberV5_(daily,'Schlaf (Stunden)',0,24,false);daily.addMultipleChoiceItem().setTitle('Energie').setChoiceValues(['1 - sehr niedrig','2 - niedrig','3 - normal','4 - gut','5 - sehr gut']).setRequired(false);addNumberV5_(daily,'Cardio (Minuten)',0,600,false);daily.addTextItem().setTitle('Cardio-Art').setRequired(false);daily.addListItem().setTitle('Trainingseinheit').setChoiceValues(['Kein Training']).setRequired(false);daily.addParagraphTextItem().setTitle('Notizen').setRequired(false);addNumberV5_(daily,'Kalorien (kcal)',0,15000,false);DAILY_MEASURE_FORM_V711.forEach(function(f){addNumberV5_(daily,f.title,f.min,f.max,false);});
  const feedback=FormApp.create('Trainingstagebuch | Trainingsfeedback',true);feedback.setDescription('Kurzes Feedback nach einer Einheit.').setConfirmationMessage('Feedback gespeichert.');feedback.addDateItem().setTitle('Datum').setRequired(true);feedback.addListItem().setTitle('Einheit').setChoiceValues(['Bitte zuerst Trainingsplan anlegen']).setRequired(false);addNumberV5_(feedback,'Schlaf (Stunden)',0,24,false);feedback.addScaleItem().setTitle('Stress (1-5)').setBounds(1,5).setLabels('niedrig','hoch').setRequired(false);feedback.addScaleItem().setTitle('Trainingslust (1-5)').setBounds(1,5).setLabels('niedrig','hoch').setRequired(false);addNumberV5_(feedback,'Session RIR',0,10,false);feedback.addMultipleChoiceItem().setTitle('Regeneration (-2 bis 2)').setChoiceValues(['-2','-1','0','1','2']).setRequired(false);feedback.addParagraphTextItem().setTitle('Bewertung / Notizen').setRequired(false);
  const props=PropertiesService.getScriptProperties();props.setProperties({V5_DAILY_FORM_ID:daily.getId(),V5_FEEDBACK_FORM_ID:feedback.getId()},false);setConfigV5_(ss,'Daily_Form_ID',daily.getId());setConfigV5_(ss,'Feedback_Form_ID',feedback.getId()); }

function addNumberV5_(form,title,min,max,required) { const v=FormApp.createTextValidation().setHelpText('Zahl zwischen '+min+' und '+max).requireNumberBetween(min,max).build();form.addTextItem().setTitle(title).setRequired(!!required).setValidation(v); }

function createTriggersV5_() { removeManagedTriggersV5_();const p=PropertiesService.getScriptProperties();ScriptApp.newTrigger('handleDailySubmitV5').forForm(FormApp.openById(p.getProperty('V5_DAILY_FORM_ID'))).onFormSubmit().create();ScriptApp.newTrigger('handleFeedbackSubmitV5').forForm(FormApp.openById(p.getProperty('V5_FEEDBACK_FORM_ID'))).onFormSubmit().create(); }

function removeManagedTriggersV5_() { ScriptApp.getProjectTriggers().forEach(function(t){if(['handleDailySubmitV5','handleFeedbackSubmitV5'].indexOf(t.getHandlerFunction())>=0)ScriptApp.deleteTrigger(t);}); }

/** M14 (V7.20.1): vorhandenen Schutz wiederverwenden statt bei jedem Aufruf einen neuen anzulegen. */
function hideSystemV5_(ss) {
  V5.SYSTEM_SHEETS.forEach(function(n){
    const s=ss.getSheetByName(n);if(!s)return;
    const has=s.getProtections(SpreadsheetApp.ProtectionType.SHEET).some(function(x){return x.getDescription()==='Systemtab';});
    if(!has)s.protect().setDescription('Systemtab').setWarningOnly(true);
    s.hideSheet();
  });
}

function formatTablesV5_(ss,full) { ['Tagesdaten','Trainingsplan_Coach','Trainingssaetze','Zielvorgaben','Trainingsfeedback','Datenqualitaet','Wochenreport','Trainingsstatus'].forEach(function(n){const sh=ss.getSheetByName(n);if(!sh)return;styleHeaderV5_(sh.getRange(1,1,1,sh.getLastColumn()));sh.setFrozenRows(1);if(sh.getLastRow()>1&&!sh.getFilter())sh.getRange(1,1,sh.getLastRow(),sh.getLastColumn()).createFilter();if(full)sh.autoResizeColumns(1,Math.min(20,sh.getLastColumn()));});const d=requireSheetV5_(ss,'Tagesdaten');d.getRange(2,2,Math.max(1,d.getLastRow()-1),1).setNumberFormat('dd.MM.yyyy');const fb=requireSheetV5_(ss,'Trainingsfeedback');fb.getRange(2,1,Math.max(1,fb.getLastRow()-1),1).setNumberFormat('dd.MM.yyyy');const s=requireSheetV5_(ss,'Trainingssaetze');s.getRange(2,2,Math.max(1,s.getLastRow()-1),1).setNumberFormat('dd.MM.yyyy HH:mm');const history=ss.getSheetByName('Trainingshistorie');if(history&&history.getLastRow()>1)history.getRange(2,1,history.getLastRow()-1,1).setNumberFormat('0');const w=requireSheetV5_(ss,'Wochenreport');w.getRange(2,2,Math.max(1,w.getLastRow()-1),2).setNumberFormat('dd.MM.yyyy');w.getRange(2,5,Math.max(1,w.getLastRow()-1),2).setNumberFormat('0.00');w.getRange(2,7,Math.max(1,w.getLastRow()-1),1).setNumberFormat('0');w.getRange(2,8,Math.max(1,w.getLastRow()-1),8).setNumberFormat('0.0');w.getRange(2,14,Math.max(1,w.getLastRow()-1),1).setNumberFormat('0');w.getRange(2,18,Math.max(1,w.getLastRow()-1),1).setNumberFormat('0.0'); }

/** H4: Schreibpfad bereinigt Freitextfelder. */
function upsertV5_(ss,name,key,keyValue,obj) { const sh=requireSheetV5_(ss,name),h=headersV5_(sh),map=headerMapV5_(h),rows=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,h.length).getValues():[],idx=rows.findIndex(function(r){return String(r[map[key]])===String(keyValue);}),row=idx>=0?rows[idx].slice():Array(h.length).fill('');h.forEach(function(k,i){if(Object.prototype.hasOwnProperty.call(obj,k)&&obj[k]!=null)row[i]=cellV7201_(k,obj[k]);});sh.getRange(idx>=0?idx+2:sh.getLastRow()+1,1,1,h.length).setValues([row]); }

function formMapV5_(e) { if(!e||!e.response)throw new Error('Formular-Ereignis fehlt.');const o={};e.response.getItemResponses().forEach(function(x){o[x.getItem().getTitle()]=x.getResponse();});return o; }

function writeObjectsV5_(ss,name,headers,objects,dateFields) { const sh=requireSheetV5_(ss,name);resetSheetV5_(sh,Math.max(100,objects.length+5),Math.max(10,headers.length));sh.getRange(1,1,1,headers.length).setValues([headers]);const rows=objects.map(function(o){return headers.map(function(h){let v=o[h];if(dateFields.indexOf(h)>=0&&v)v=v5Date_(v);return blankV5_(v);});});if(rows.length)sh.getRange(2,1,rows.length,headers.length).setValues(rows); }

function appendObjectsV5_(ss,name,objects) { if(!objects.length)return;const sh=requireSheetV5_(ss,name),h=headersV5_(sh),rows=objects.map(function(o){return h.map(function(k){return cellV7201_(k,blankV5_(o[k]));});});sh.getRange(sh.getLastRow()+1,1,rows.length,h.length).setValues(rows); }

/** H1 (V7.20.1): withRow=true liefert __row (Sheet-Zeilennummer). Leerzeilen werden
 * weiterhin uebersprungen, die Zeilennummer bleibt aber korrekt. */
function readObjectsV5_(ss,name,withRow) {
  const sh=requireSheetV5_(ss,name),h=headersV5_(sh);
  if(sh.getLastRow()<2)return[];
  const out=[];
  sh.getRange(2,1,sh.getLastRow()-1,h.length).getValues().forEach(function(r,i){
    if(!r.some(function(v){return v!=='';}))return;
    const o={};h.forEach(function(k,j){o[k]=r[j];});
    if(withRow)o.__row=i+2;
    out.push(o);
  });
  return out;
}

function headersV5_(sh) { return sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0].map(String); }

function headerMapV5_(h) { const m={};h.forEach(function(x,i){m[x]=i;});return m; }

function requireSheetV5_(ss,n) { const sh=ss.getSheetByName(n);if(!sh)throw new Error('Tab fehlt: '+n);return sh; }

function resetSheetV5_(sh,rows,cols) { if(sh.getFilter())sh.getFilter().remove();sh.getCharts().forEach(function(c){sh.removeChart(c);});sh.clear();sh.clearConditionalFormatRules();if(sh.getMaxRows()<rows)sh.insertRowsAfter(sh.getMaxRows(),rows-sh.getMaxRows());if(sh.getMaxColumns()<cols)sh.insertColumnsAfter(sh.getMaxColumns(),cols-sh.getMaxColumns());sh.setHiddenGridlines(true); }

function styleHeaderV5_(r) { r.setBackground(V5.COLORS.navy).setFontColor(V5.COLORS.white).setFontWeight('bold').setHorizontalAlignment('center'); }

function blankV5_(v) { return v==null?'':v; }

function setConfigV5_(ss,key,value) { const sh=requireSheetV5_(ss,'Konfiguration'),rows=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,2).getValues():[],i=rows.findIndex(function(r){return String(r[0])===String(key);});if(i>=0)sh.getRange(i+2,2).setValue(value);else sh.appendRow([key,value,'']); }

function getConfigV5_(ss,key) { const sh=requireSheetV5_(ss,'Konfiguration'),rows=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,2).getValues():[],r=rows.find(function(x){return String(x[0])===String(key);});return r?r[1]:''; }

function activeWeekV5_(ss,plan) { let w=v5Number_(getConfigV5_(ss,'Aktive_Woche_Override'));if(w==null)w=weekForDateV5_(new Date(),getConfigV5_(ss,'Startdatum'));const max=Math.max(1,...plan.map(function(p){return Number(p.Woche)||0;}));return Math.max(1,Math.min(max,Math.floor(w||1))); }

function installedSpreadsheetV5_() { const p=PropertiesService.getScriptProperties(),id=p.getProperty('V5_SPREADSHEET_ID');if(!p.getProperty('V5_INSTALLATION_ID'))throw new Error('Keine Installation vorhanden. FÃ¼r eine neue Person SETUP_NEW_PERSON_V6 in einer leeren Tabelle verwenden.');return SpreadsheetApp.openById(id); }

/** Short lock ONLY for source mutations, not for analytics or coach-file replication. */
function withLockV5_(fn) {
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(8000))throw new Error('Das Trainingstagebuch ist kurzzeitig belegt. Bitte nach einigen Sekunden erneut versuchen.');
  try{return fn();}finally{lock.releaseLock();}
}

/** H7 (V7.20.1): kurzer Lock fuer Read-Modify-Write auf Script Properties.
 * Faellt bei Zeitueberschreitung auf ungesperrten Betrieb zurueck, ein verlorenes
 * Dirty-Signal waere schlimmer als ein kurzzeitig ungesperrter Schreibzugriff. */
function withPropsLockV7201_(fn) {
  const lock=LockService.getScriptLock();
  let got=false;
  try{got=lock.tryLock(10000);}catch(e){got=false;}
  try{return fn();}finally{if(got){try{lock.releaseLock();}catch(e){}}}
}

/** A durable maintenance lease. The global Apps Script lock is held only while
 * claiming/releasing a token, never during multi-sheet and multi-file I/O.
 * A stale token expires after 35 minutes. DO NOT clear an active lease manually. */
function acquireMaintenanceLeaseV718_(kind){
  const guard=LockService.getScriptLock();
  if(!guard.tryLock(5000))return null;
  try{
    const props=PropertiesService.getScriptProperties();
    const key='V718_MAINTENANCE_LEASE',raw=props.getProperty(key);
    if(raw){
      let held=null;try{held=JSON.parse(raw);}catch(_error){}
      if(held&&Number.isFinite(Number(held.at))&&Date.now()-Number(held.at)<35*60*1000)return null;
      Logger.log('V7.18: Abgelaufene Wartungsreservierung erkannt: '+String(held&&held.kind||'unbekannt'));
    }
    const token=Utilities.getUuid();
    props.setProperty(key,JSON.stringify({token:token,kind:String(kind),at:Date.now()}));
    return token;
  }finally{guard.releaseLock();}
}
/** M4 (V7.20.1): drei Versuche, danach loggen statt werfen. Ein Wurf im finally
 * wuerde den urspruenglichen Fehler maskieren. Das Token wird verglichen, daher
 * ist das Loeschen auch ohne Lock sicher genug. */
function releaseMaintenanceLeaseV718_(token){
  if(!token)return;
  const guard=LockService.getScriptLock();
  let locked=false;
  for(let i=0;i<3&&!locked;i++){try{locked=guard.tryLock(5000);}catch(e){locked=false;}}
  try{
    const props=PropertiesService.getScriptProperties(),key='V718_MAINTENANCE_LEASE';
    const raw=props.getProperty(key);let held=null;
    try{held=raw?JSON.parse(raw):null;}catch(_error){}
    if(held&&held.token===token)props.deleteProperty(key);
  }catch(e){Logger.log('Wartungsreservierung konnte nicht freigegeben werden: '+String(e));}
  finally{if(locked){try{guard.releaseLock();}catch(e){}}}
}
function CHECK_WARTUNG_V718(){
  const p=PropertiesService.getScriptProperties();
  const raw=p.getProperty('V718_MAINTENANCE_LEASE');
  const result={version:V5.VERSION,maintenance:raw?JSON.parse(raw):null,dirty:p.getProperty('V713_SYNC_DIRTY'),lastError:p.getProperty('V713_LAST_ERROR')};
  Logger.log(JSON.stringify(result));return result;
}

function v5Bool_(v) { return v===true||String(v).toLowerCase()==='true'||String(v).toLowerCase()==='wahr'||String(v)==='1'; }

function v5Number_(v) { if(v==null||v==='')return null;if(typeof v==='number')return isFinite(v)?v:null;let s=String(v).trim().replace(/\s/g,'');if(!s)return null;if(s.indexOf(',')>=0)s=s.replace(/\./g,'').replace(',','.');const n=Number(s);return isFinite(n)?n:null; }

function v5Date_(v) { if(v instanceof Date)return new Date(v.getFullYear(),v.getMonth(),v.getDate(),12);if(!v)return null;const s=String(v).trim();let m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);if(m)return new Date(Number(m[1]),Number(m[2])-1,Number(m[3]),12);m=s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);if(m)return new Date(Number(m[3]),Number(m[2])-1,Number(m[1]),12);const d=new Date(v);return isNaN(d.getTime())?null:new Date(d.getFullYear(),d.getMonth(),d.getDate(),12); }

function v5Iso_(v) { const d=v5Date_(v);return d?[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'):''; }

function addDaysV5_(v,n) { const d=v5Date_(v);if(!d)return null;d.setDate(d.getDate()+Number(n||0));return d; }

function weekForDateV5_(v,start) { const d=v5Date_(v),s=v5Date_(start);if(!d||!s)return null;const a=Date.UTC(d.getFullYear(),d.getMonth(),d.getDate()),b=Date.UTC(s.getFullYear(),s.getMonth(),s.getDate());return Math.floor((a-b)/86400000/7)+1; }

function meanV5_(a) { const v=a.map(v5Number_).filter(function(x){return x!=null;});return v.length?v.reduce(function(x,y){return x+y;},0)/v.length:null; }

function sumV5_(a) { const v=a.map(v5Number_).filter(function(x){return x!=null;});return v.length?v.reduce(function(x,y){return x+y;},0):null; }

function v5Round_(v,d) { return v==null?null:Math.round((Number(v)+Number.EPSILON)*Math.pow(10,d))/Math.pow(10,d); }

function caloriesV5_(p,c,f) { p=v5Number_(p);c=v5Number_(c);f=v5Number_(f);return p==null||c==null||f==null?null:v5Round_(p*4.1+c*4.1+f*9.3,0); }

function parseWeightsV5_(raw,count) { const n=Math.max(1,Number(count||1));if(raw==null||String(raw).trim()==='')return Array(n).fill(null);if(typeof raw==='number')return Array(n).fill(raw);const p=String(raw).split(/[|/;]/).map(v5Number_),valid=p.filter(function(x){return x!=null;});if(!valid.length)return Array(n).fill(null);if(valid.length===1)return Array(n).fill(valid[0]);const out=[];for(let i=0;i<n;i++)out.push(p[i]!=null?p[i]:null);return out; }

function buildHistoryV52_(ss,setsIn){
 let sh=ss.getSheetByName('Trainingshistorie');if(!sh)sh=ss.insertSheet('Trainingshistorie');
 const rows=historyDataV52_(ss,setsIn).map(function(x){return [x.week,x.unit,x.exercise,x.exerciseId,x.position,x.set,x.weight==null?'':x.weight,x.reps==null?'':x.reps,x.rir==null?'':x.rir,x.date,x.sessionId,x.source,x.volume==null?'':x.volume,x.trend,x.trendPct==null?'':x.trendPct];});
 if(sh.getFilter())sh.getFilter().remove();sh.clear();
 sh.getRange(1,1,1,HISTORY_HEADERS_V52.length).setValues([HISTORY_HEADERS_V52]);
 if(rows.length)sh.getRange(2,1,rows.length,HISTORY_HEADERS_V52.length).setValues(rows);
 sh.getRange(1,1,1,HISTORY_HEADERS_V52.length).setBackground('#17365d').setFontColor('white').setFontWeight('bold');
 if(rows.length)sh.getRange(1,1,rows.length+1,HISTORY_HEADERS_V52.length).createFilter();
 sh.setFrozenRows(1);sh.setFrozenColumns(3);sh.setColumnWidth(3,230);
 if(rows.length){sh.getRange(2,1,rows.length,1).setNumberFormat('0');sh.getRange(2,7,rows.length,1).setNumberFormat('0.0');sh.getRange(2,15,rows.length,1).setNumberFormat('0.0');}
 return {rows:rows.length};
}

/** Mark original sync + reports dirty. Enqueue only after a real data change. */
function markReportsDirtyV54_(skipSchedule){
  const p=PropertiesService.getScriptProperties();
  const stamp=String(Date.now())+'-'+Utilities.getUuid();
  p.setProperties({'V54_DIRTY_AT':stamp,'V713_SYNC_DIRTY':stamp},false);
  p.deleteProperty('V713_RETRY_COUNT');
  if(skipSchedule!==true&&p.getProperty('V713_EVENT_ENABLED')==='true'){
    try{scheduleOneShotUpdateV713_();}
    catch(error){
      p.setProperty('V713_LAST_SCHEDULE_ERROR',String(error&&error.message||error));
      Logger.log('Ereignis-Verarbeitung konnte nicht vorgemerkt werden: '+String(error));
    }
  }
}

function PROCESS_PENDING_REPORTS_V54(){
  const props=PropertiesService.getScriptProperties();
  const marker=props.getProperty('V54_DIRTY_AT');
  if(!marker)return {status:'SKIPPED',reason:'NO_NEW_DATA'};
  const lease=acquireMaintenanceLeaseV718_('REPORTS');
  if(!lease)return {status:'SKIPPED',reason:'MAINTENANCE_BUSY'};
  try{
    refreshInternalV5_(installedSpreadsheetV5_(),chartsStaleV7203_());
    if(props.getProperty('V54_DIRTY_AT')===marker)props.deleteProperty('V54_DIRTY_AT');
    props.setProperty('V54_LAST_REFRESH',new Date().toISOString());
    return {status:'REFRESHED',at:props.getProperty('V54_LAST_REFRESH')};
  }finally{releaseMaintenanceLeaseV718_(lease);}
}

function REFRESH_REPORTS_NOW_V54(){
  const lease=acquireMaintenanceLeaseV718_('MANUAL_REPORTS');
  if(!lease)throw new Error('Synchronisierung oder Berichtserstellung lÃ¤uft bereits. Bitte spÃ¤ter erneut versuchen.');
  try{
    const ss=installedSpreadsheetV5_(),props=PropertiesService.getScriptProperties();
    const marker=props.getProperty('V54_DIRTY_AT');
    refreshInternalV5_(ss,true);
    if(props.getProperty('V54_DIRTY_AT')===marker)props.deleteProperty('V54_DIRTY_AT');
    props.setProperty('V54_LAST_REFRESH',new Date().toISOString());
    return {status:'REFRESHED',at:props.getProperty('V54_LAST_REFRESH')};
  }finally{releaseMaintenanceLeaseV718_(lease);}
}

function onEdit(e) {
  if (!e || !e.range) return;
  const sheet=e.range.getSheet(), name=sheet.getName();
  if (name==='Trainingsplan_Coach' && e.range.getRow()>1) {
    // Fill immutable keys when the coach adds a row directly to Sheets.
    const h=headerMapV5_(headersV5_(sheet));
    const first=e.range.getRow(),last=e.range.getLastRow();
    const edited=sheet.getRange(first,1,last-first+1,sheet.getLastColumn()).getValues();
    for(let r=first;r<=last;r++){
      const data=edited[r-first];
      if(!String(data[h.Uebung]||'').trim())continue;
      if(!data[h.Plan_ID])sheet.getRange(r,h.Plan_ID+1).setValue('P-'+Utilities.getUuid());
      if(!data[h.Uebung_ID])sheet.getRange(r,h.Uebung_ID+1).setValue('E-'+Utilities.getUuid());
      if(h.Planposition_ID!==undefined&&!data[h.Planposition_ID])sheet.getRange(r,h.Planposition_ID+1).setValue('PP-'+Utilities.getUuid());
      if(data[h.Aktiv]==='')sheet.getRange(r,h.Aktiv+1).setValue(true);
    }
  }
  if (['Trainingsplan_Coach','Zielvorgaben','Trainingssaetze','Trainingssessions','Tagesdaten','Trainingsfeedback'].indexOf(name)<0)return;
  if(PropertiesService.getScriptProperties().getProperty('V713_EVENT_ENABLED')!=='true')markReportsDirtyV54_(true);
}

function AUDIT_RUNTIME_V6() {
  const ss=installedSpreadsheetV5_();
  const required=['START','Datentracker','Datenvisualisierung','Wochenreport','Trainingsplan_Coach','Zielvorgaben','Tagesdaten','Trainingssaetze','Trainingssessions','Trainingsfeedback'];
  const missing=required.filter(function(n){return !ss.getSheetByName(n);});
  const plan=ss.getSheetByName('Trainingsplan_Coach');
  const allPlans=plan ? readObjectsV5_(ss,'Trainingsplan_Coach') : [];
  const bad=allPlans.filter(function(p){return v5Bool_(p.Aktiv) && (!v5Number_(p.Saetze_SOLL)||!String(p.Wdh_SOLL||'').trim());});
  const idSet=new Set();const dup=[];
  allPlans.forEach(function(p){const id=String(p.Plan_ID||'');if(idSet.has(id))dup.push(id);idSet.add(id);});
  const triggers={};ScriptApp.getProjectTriggers().forEach(function(t){const k=t.getHandlerFunction();triggers[k]=(triggers[k]||0)+1;});
  let tzWarning='';
  try{if(Session.getScriptTimeZone()!==V5.TZ)tzWarning='Skript-Zeitzone '+Session.getScriptTimeZone()+' weicht von '+V5.TZ+' ab.';}catch(e){}
  return {version:V5.VERSION,missingSheets:missing,invalidActivePlans:bad.map(function(p){return p.Plan_ID;}),duplicatePlanIds:dup,
    sessions: ss.getSheetByName('Trainingssessions')?Math.max(0,ss.getSheetByName('Trainingssessions').getLastRow()-1):0,
    triggers:triggers, dirty:!!PropertiesService.getScriptProperties().getProperty('V54_DIRTY_AT'),
    lastRefresh:PropertiesService.getScriptProperties().getProperty('V54_LAST_REFRESH')||'',
    timezoneWarning:tzWarning,
    status:missing.length||bad.length||dup.length?'CHECK':'OK'};
}

function SETUP_NEW_PERSON_V6() {
  return withLockV5_(function(){
    const props=PropertiesService.getScriptProperties(),ss=SpreadsheetApp.getActiveSpreadsheet();
    if(props.getProperty('V5_INSTALLATION_ID'))throw new Error('Dieses Projekt ist bereits installiert.');
    if(ss.getSheets().some(function(s){return s.getLastRow()>1||String(s.getRange('A1').getValue()||'')!=='';}))throw new Error('Nur in einer neuen, vollstÃ¤ndig leeren Tabelle ausfÃ¼hren.');
    const names=V5.VISIBLE_SHEETS.concat(V5.SYSTEM_SHEETS).concat(['Trainingssessions','Trainingshistorie']);
    names.forEach(function(n){if(!ss.getSheetByName(n))ss.insertSheet(n);});
    const emptyMap={Tagesdaten:HEADERS_V5.Tagesdaten,Trainingsplan_Coach:HEADERS_V5.Trainingsplan_Coach,Trainingssaetze:HEADERS_V5.Trainingssaetze,
      Zielvorgaben:HEADERS_V5.Zielvorgaben,Trainingsfeedback:HEADERS_V5.Trainingsfeedback,Datenqualitaet:HEADERS_V5.Datenqualitaet,
      Wochenreport:HEADERS_V5.Wochenreport,Trainingsstatus:HEADERS_V5.Trainingsstatus,Trainingssessions:SESSION_HEADERS_V51};
    Object.keys(emptyMap).forEach(function(n){const sh=ss.getSheetByName(n),h=emptyMap[n];sh.getRange(1,1,1,h.length).setValues([h]);styleHeaderV5_(sh.getRange(1,1,1,h.length));sh.setFrozenRows(1);});
    ensureSessionStructureV51_(ss);ensureVideoSheetV76_(ss);
    repsTextRepairSourceV717_(ss);
    const today=new Date();today.setHours(12,0,0,0);
    const config=[['Schluessel','Wert','Hinweis'],['Version',V5.VERSION,'Runtime'],['Startdatum',today,'Anpassbar: Woche 1'],['Startgewicht_kg','','Optional'],
      ['Aktive_Woche_Override','','Leer = aus Startdatum'],['WebApp_URL','','Nach Web-App-Deployment registrieren'],['Daily_Form_ID','',''],['Feedback_Form_ID','',''],['Letzte_Aktualisierung','','']];
    ss.getSheetByName('Konfiguration').getRange(1,1,config.length,3).setValues(config);
    createFormsV5_(ss);
    props.setProperties({V5_INSTALLATION_ID:Utilities.getUuid(),V5_SPREADSHEET_ID:ss.getId(),V5_VERSION:V5.VERSION},false);
    createTriggersV5_();enableEventUpdatesV713_();buildStartV5_(ss);buildLinksV5_(ss);
    return {status:'CREATED',spreadsheet:ss.getUrl(),next:'Coach erstellt PlÃ¤ne im Tab Trainingsplan_Coach und Ziele in Zielvorgaben; dann REFRESH_REPORTS_NOW_V54, Web-App bereitstellen, REGISTER_WEBAPP_V5.'};
  });
}

function getWellnessChartsV61() {
  const ss=installedSpreadsheetV5_();
  const days=readObjectsV5_(ss,'Tagesdaten').filter(function(r){return !!v5Date_(r.Datum);})
    .sort(function(a,b){return v5Date_(a.Datum)-v5Date_(b.Datum);});
  const goals=readObjectsV5_(ss,'Zielvorgaben');
  const goalIndex={};goals.forEach(function(g){const n=Number(g.Woche);if(Number.isInteger(n)&&n>0)goalIndex[n]=g;});
  const startDate=getConfigV5_(ss,'Startdatum');
  const bucket={};
  days.forEach(function(d){
    const w=weekForDateV5_(d.Datum,startDate);
    if(!Number.isInteger(w)||w<1)return;
    if(!bucket[w])bucket[w]=[];
    bucket[w].push(d);
  });
  const weekKeys=Object.keys(bucket).map(Number).sort(function(a,b){return a-b;});
  const weekFields={
    Kalorien_IST:'Kalorien_kcal',Protein_IST_g:'Protein_g',Kohlenhydrate_IST_g:'Kohlenhydrate_g',
    Fett_IST_g:'Fett_g',Gewicht_IST_kg:'Gewicht_kg',Schritte_IST:'Schritte',
    Schlaf_IST_h:'Schlaf_h',Ballaststoffe_IST_g:'Ballaststoffe_g',Feedings_IST:'Protein_Feedings',
    Saettigung_IST:'Saettigung',Cardio_IST_min:'Cardio_min'
  };
  return wellnessSpecsV61_().map(function(spec){
    const points=spec.period==='day'?days.map(function(r){
      const actual=spec.key==='Kalorien_kcal' ? wellnessCalV69_(r) : v5Number_(r[spec.key]);
      const targetRow=goalIndex[weekForDateV5_(r.Datum,startDate)]||{};
      return {label:v5Iso_(r.Datum),actual:actual,target:spec.goal?v5Number_(targetRow[spec.goal]):null};
    }):weekKeys.map(function(w){
      const rr=bucket[w],field=weekFields[spec.key];
      const observed=rr.map(function(d){return field==='Kalorien_kcal'?wellnessCalV69_(d):v5Number_(d[field]);}).filter(function(v){return v!==null;});
      const actual=observed.length?(spec.key==='Cardio_IST_min'?sumV5_(observed):meanV5_(observed)):null;
      return {label:'W'+w,actual:actual,target:spec.goal?v5Number_((goalIndex[w]||{})[spec.goal]):null};
    });
    return {title:spec.title,unit:spec.unit,period:spec.period,digits:spec.digits,
      points:points.filter(function(p){return p.label&&p.actual!==null&&Number.isFinite(p.actual);})};
  });
}

function wellnessCalV69_(r){
  const c=v5Number_(r.Kalorien_kcal);
  return c!==null?c:caloriesV5_(r.Protein_g,r.Kohlenhydrate_g,r.Fett_g);
}

function wellnessSpecsV61_(){return [
  {title:'Kalorienaufnahme',key:'Kalorien_IST',goal:'Kalorien_SOLL',unit:'kcal / Tag (Wochenschnitt)',period:'week',digits:0},
  {title:'Proteinaufnahme',key:'Protein_IST_g',goal:'Protein_SOLL_g',unit:'g / Tag (Wochenschnitt)',period:'week',digits:1},
  {title:'Kohlenhydrataufnahme',key:'Kohlenhydrate_IST_g',goal:'Kohlenhydrate_SOLL_g',unit:'g / Tag (Wochenschnitt)',period:'week',digits:1},
  {title:'Fettaufnahme',key:'Fett_IST_g',goal:'Fett_SOLL_g',unit:'g / Tag (Wochenschnitt)',period:'week',digits:1},
  {title:'KÃ¶rpergewicht',key:'Gewicht_IST_kg',goal:'Gewicht_SOLL_kg',unit:'kg',period:'week',digits:2},
  {title:'Schritte',key:'Schritte_IST',goal:'Schritte_SOLL',unit:'Schritte / Tag (Wochenschnitt)',period:'week',digits:0},
  {title:'Schlaf',key:'Schlaf_IST_h',unit:'Stunden / Tag (Wochenschnitt)',period:'week',digits:1},
  {title:'Ballaststoffe',key:'Ballaststoffe_IST_g',goal:'Ballaststoffe_SOLL_g',unit:'g / Tag (Wochenschnitt)',period:'week',digits:1},
  {title:'Protein-Feedings',key:'Feedings_IST',goal:'Feedings_SOLL',unit:'Anzahl / Tag (Wochenschnitt)',period:'week',digits:1},
  {title:'SÃ¤ttigung',key:'Saettigung_IST',goal:'Saettigung_SOLL',unit:'Skala 1â5',period:'week',digits:1},
  {title:'Cardio',key:'Cardio_IST_min',goal:'Cardio_SOLL_min',unit:'Minuten / Woche',period:'week',digits:0},
  {title:'Kalorien tÃ¤glich',key:'Kalorien_kcal',goal:'Kalorien_SOLL',unit:'kcal',period:'day',digits:0},
  {title:'KÃ¶rpergewicht tÃ¤glich',key:'Gewicht_kg',unit:'kg',period:'day',digits:2},
  {title:'Protein tÃ¤glich',key:'Protein_g',goal:'Protein_SOLL_g',unit:'g',period:'day',digits:1},
  {title:'Kohlenhydrate tÃ¤glich',key:'Kohlenhydrate_g',goal:'Kohlenhydrate_SOLL_g',unit:'g',period:'day',digits:1},
  {title:'Fett tÃ¤glich',key:'Fett_g',goal:'Fett_SOLL_g',unit:'g',period:'day',digits:1},
  {title:'Schritte tÃ¤glich',key:'Schritte',unit:'Schritte',period:'day',digits:0},
  {title:'Schlaf tÃ¤glich',key:'Schlaf_h',unit:'Stunden',period:'day',digits:1},
  {title:'Ballaststoffe tÃ¤glich',key:'Ballaststoffe_g',unit:'g',period:'day',digits:1},
  {title:'Cardio tÃ¤glich',key:'Cardio_min',unit:'Minuten',period:'day',digits:0}
]}

function CHECK_NEXT_WEEK_V76(){const ss=installedSpreadsheetV5_(),w=recommendedWeekV76_(ss);const status=trainingStateV5_(ss,w);const result={recommendedWeek:w,units:status.units.map(u=>({unit:u.code,status:u.status}))};Logger.log(JSON.stringify(result));return result;}


// =================== Training.gs ===================

function upsertDailyByDateV711_(ss,rec){
  const sh=requireSheetV5_(ss,'Tagesdaten');
  const h=headersV5_(sh),dateCol=h.indexOf('Datum'),idCol=h.indexOf('Record_ID');
  if(dateCol<0||idCol<0)throw new Error('Tagesdaten benÃ¶tigt Datum und Record_ID.');
  const n=Math.max(0,sh.getLastRow()-1),dates=n?sh.getRange(2,dateCol+1,n,1).getValues():[];
  const matching=[];dates.forEach(function(row,i){if(v5Iso_(row[0])===v5Iso_(rec.Datum))matching.push(i+2);});
  if(matching.length>1)throw new Error('Mehrfache Tagesdaten am '+v5Iso_(rec.Datum)+'. Bitte vorhandene EintrÃ¤ge zunÃ¤chst prÃ¼fen.');
  if(!matching.length)return upsertV5_(ss,'Tagesdaten','Record_ID',rec.Record_ID,rec);
  const rowNumber=matching[0],values=sh.getRange(rowNumber,1,1,h.length).getValues()[0];
  h.forEach(function(key,i){
    if(key==='Record_ID'&&values[i])return;
    const v=rec[key];if(v!==undefined&&v!==null&&v!=='')values[i]=cellV7201_(key,v);
  });
  sh.getRange(rowNumber,1,1,h.length).setValues([values]);
}

function handleDailySubmitV5(e){
  return withLockV5_(function(){
    const ss=installedSpreadsheetV5_();
    ensureDailyColumnsV711_(ss);
    const m=formMapV5_(e), date=v5Date_(m['Datum']);
    if(!date)throw new Error('Datum fehlt.');
    const rec={Record_ID:'D-'+v5Iso_(date),Datum:date,Quelle:'FORM',Datenstatus:'ERFASST'};
    const numeric={
      'Gewicht (kg)':'Gewicht_kg','Protein (g)':'Protein_g','Kohlenhydrate (g)':'Kohlenhydrate_g',
      'Fett (g)':'Fett_g','Ballaststoffe (g)':'Ballaststoffe_g','Protein-Feedings':'Protein_Feedings',
      'SÃ¤ttigung (1-5)':'Saettigung','Schritte':'Schritte','Schlaf (Stunden)':'Schlaf_h',
      'Cardio (Minuten)':'Cardio_min','Kalorien (kcal)':'Kalorien_kcal'
    };
    DAILY_MEASURE_FORM_V711.forEach(function(f){numeric[f.title]=f.key;});
    Object.keys(numeric).forEach(function(title){
      const raw=m[title];if(raw==null||String(raw).trim()==='')return;
      const value=v5Number_(raw);
      if(value==null)throw new Error('UngÃ¼ltiger Zahlenwert: '+title);
      if(title==='Kalorien (kcal)'&&(value<0||value>15000))throw new Error('Kalorien auÃerhalb des gÃ¼ltigen Bereichs.');
      const measure=DAILY_MEASURE_FORM_V711.find(x=>x.title===title);
      if(measure&&(value<measure.min||value>measure.max))throw new Error('KÃ¶rpermaÃ auÃerhalb des zulÃ¤ssigen Bereichs: '+title);
      rec[numeric[title]]=value;
    });
    const text={'Uhrzeit der Einwaage (HH:MM)':'Uhrzeit','Energie':'Energie',
      'Cardio-Art':'Cardio_Typ','Trainingseinheit':'Einheit','Notizen':'Notizen'};
    Object.keys(text).forEach(function(title){
      const raw=m[title];if(raw==null||String(raw).trim()==='')return;
      const value=String(raw).trim();
      if(title==='Trainingseinheit'&&value==='Kein Training')return;
      rec[text[title]]=value; // Freitext wird in upsert/append bereinigt (cellV7201_)
    });
    if(!Object.prototype.hasOwnProperty.call(rec,'Kalorien_kcal')){
      const existing=readObjectsV5_(ss,'Tagesdaten').find(x=>v5Iso_(x.Datum)===v5Iso_(date))||{};
      const priorCalories=v5Number_(existing.Kalorien_kcal);
      const p=rec.Protein_g!=null?rec.Protein_g:existing.Protein_g;
      const c=rec.Kohlenhydrate_g!=null?rec.Kohlenhydrate_g:existing.Kohlenhydrate_g;
      const f=rec.Fett_g!=null?rec.Fett_g:existing.Fett_g;
      const kcal=caloriesV5_(p,c,f);
      if(kcal!=null&&priorCalories==null)rec.Kalorien_kcal=kcal;
    }
    upsertDailyByDateV711_(ss,rec);
    markReportsDirtyV54_();
  });
}

function handleFeedbackSubmitV5(e){
 return withLockV5_(function(){
  const ss=installedSpreadsheetV5_(),m=formMapV5_(e),d=v5Date_(m['Datum']);
  if(!d)throw new Error('Datum fehlt.');
  appendObjectsV5_(ss,'Trainingsfeedback',[{Datum:d,Woche:weekForDateV5_(d,getConfigV5_(ss,'Startdatum')),Einheit:String(m['Einheit']||''),Schlaf_h:v5Number_(m['Schlaf (Stunden)']),Stress:v5Number_(m['Stress (1-5)']),Trainingslust:v5Number_(m['Trainingslust (1-5)']),Session_RIR:v5Number_(m['Session RIR']),Regeneration:v5Number_(m['Regeneration (-2 bis 2)']),Bewertung:String(m['Bewertung / Notizen']||''),Quelle:'FORM'}]);
  markReportsDirtyV54_();
 });
}

function trainingStateV5_(ss,selectedWeek,snap) {
  snap=snap||readSnapshotV7203_(ss);
  const plan=snap.plan,sets=snap.sets,sessionsForStatusV73_=snap.sessions,idx=snap.idx;
  const maxWeek=Math.max(1,...plan.map(function(p){return Number(p.Woche)||0;}));
  let week=selectedWeek==null?v5Number_(getConfigV5_(ss,'Aktive_Woche_Override')):v5Number_(selectedWeek);
  if(week==null)week=weekForDateV5_(new Date(),getConfigV5_(ss,'Startdatum'));
  week=Math.max(1,Math.min(maxWeek,Math.floor(week||1)));
  const units=[];
  const weekPlan=plan.filter(function(p){return Number(p.Woche)===week&&v5Bool_(p.Aktiv);});
  unitCodesV65_(plan,week).forEach(function(code){
    const unitPlan=weekPlan.filter(function(p){return String(p.Einheit)===code;})
      .sort(function(a,b){return Number(a.Position)-Number(b.Position);});
    const exercises=unitPlan.map(function(p){
      // Mehrere Planzeilen duerfen dieselbe Uebungs-ID tragen (z. B. zwei schwere Saetze
      // plus ein separater Finisher). Ihre Historie wird dann zusaetzlich ueber die Position getrennt.
      const duplicate=unitPlan.some(function(other){return other!==p&&String(other.Uebung_ID)===String(p.Uebung_ID);});
      return exerciseStateV5_(p,sets,week,duplicate,idx);
    });
    if(exercises.length){const finished=exercises.filter(function(e){return e.completed;}).length;units.push({code:code,exercises:exercises,completed:finished,total:exercises.length,status:sessionStatusV73_(sessionsForStatusV73_,week,code)==='ABGESCHLOSSEN'?'ABGESCHLOSSEN':(finished===exercises.length?'ABGESCHLOSSEN':(finished?'IN_BEARBEITUNG':'OFFEN'))});}
  });
  const open=units.filter(function(u){return u.status!=='ABGESCHLOSSEN';});
  let recommended=open.length?open[0].code:'';
  const completed=units.filter(function(u){return u.status==='ABGESCHLOSSEN';});
  if(completed.length&&open.length){const last=completed[completed.length-1].code;const order=units.map(function(u){return u.code;});for(let i=1;i<=order.length;i++){const next=order[(order.indexOf(last)+i)%order.length];if(open.some(function(u){return u.code===next;})){recommended=next;break;}}}
  units.forEach(function(u){u.recommended=u.code===recommended;});
  return {week:week,maxWeek:maxWeek,recommendedUnit:recommended,units:units,allComplete:open.length===0,updatedAt:Utilities.formatDate(new Date(),V5.TZ,'dd.MM.yyyy HH:mm')};
}

function exerciseStateV5_(p,sets,week,strictPlanPosition,idx) {
  const previous=previousRoundV5_(sets,p,week,strictPlanPosition,idx),planned=parseWeightsV5_(p.Gewicht_SOLL_kg,Number(p.Saetze_SOLL));
  const current=(idx?(idx.byWeekUnit.get(week+'|'+String(p.Einheit))||[]):sets).filter(function(x){return v5Bool_(x.Aktiv)&&Number(x.Woche)===week&&String(x.Einheit)===String(p.Einheit)&&samePlanPositionV76_(x,p)&&String(x.Uebung_ID)===String(p.Uebung_ID);}).sort(function(a,b){return Number(a.Satz_Nr)-Number(b.Satz_Nr);});
  const existing=current.map(function(x){return {set:Number(x.Satz_Nr),weight:v5Number_(x.Gewicht_kg),reps:v5Number_(x.Wiederholungen),rir:v5Number_(x.RIR),note:String(x.Notiz||'')};});
  const count=Math.max(1,Number(p.Saetze_SOLL)),suggested=[];let hasPlan=false;
  for(let i=0;i<count;i++){const pw=planned[i],old=previous&&previous.sets[i]?previous.sets[i].weight:null;if(pw!=null)hasPlan=true;suggested.push(pw!=null?pw:old);}
  return {planId:String(p.Plan_ID),planPositionId:String(p.Planposition_ID||''),position:Number(p.Position),exerciseId:String(p.Uebung_ID),exercise:String(p.Uebung),muscleGroup:String(p.Muskelgruppe||''),setsPlanned:count,repTarget:repsTargetV52_(p.Wdh_SOLL),rirTarget:v5Number_(p.RIR_SOLL),technique:String(p.Technik||''),note:String(p.Plan_Notiz||''),previousRound:previous,prescribedWeights:planned,suggestedWeights:suggested,weightSource:hasPlan?'Coach-Vorgabe':(previous?'vorherige Runde':'keine Vorgabe'),currentSets:existing,completed:existing.length>=count};
}

function previousRoundV5_(sets,p,week,strictPlanPosition,idx) {
  function eligible(s) {
    const flags=String(s.Qualitaetsflags||'').toUpperCase();
    const source=String(s.Quelle||'').toUpperCase();
    if(/ERSETZT|DURCH_NEUE_ERFASSUNG/.test(flags))return false;
    if(v5Bool_(s.Aktiv))return true;
    return source==='IMPORT' &&
      flags.indexOf('DATUM_NUR_ABGELEITET_NACH_STICHTAG')>=0;
  }
  const candidates=(idx?(idx.byEx.get(String(p.Einheit).trim()+'|'+String(p.Uebung_ID).trim())||[]):sets).filter(function(s){
    return eligible(s) &&
      Number(s.Woche)>0 && Number(s.Woche)<Number(week) &&
      String(s.Einheit).trim()===String(p.Einheit).trim() &&
      String(s.Uebung_ID).trim()===String(p.Uebung_ID).trim() &&
      (String(s.Planposition_ID||'')&&String(p.Planposition_ID||'') ? String(s.Planposition_ID)===String(p.Planposition_ID) : (!strictPlanPosition || Number(s.Position)===Number(p.Position)));
  });
  if(!candidates.length)return null;
  const latestWeek=Math.max.apply(null,candidates.map(function(s){return Number(s.Woche);}));
  const inWeek=candidates.filter(function(s){return Number(s.Woche)===latestWeek;});
  function groupKey(s){
    const session=String(s.Session_ID||'').trim();
    if(session)return 'SESSION:'+session;
    const d=v5Date_(s.Datum);
    return 'DAY:'+(d?v5Iso_(d):'OHNE_DATUM');
  }
  const groups=new Map();
  inWeek.forEach(function(s){const k=groupKey(s);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(s);});
  const rounds=[...groups.values()];
  function latestDate(rows){return Math.max.apply(null,rows.map(function(s){const d=v5Date_(s.Datum);return d&&!isNaN(d.getTime())?d.getTime():0;}));}
  rounds.sort(function(a,b){
    const time=latestDate(b)-latestDate(a);
    if(time)return time;
    return b.filter(function(s){return v5Bool_(s.Aktiv);}).length-a.filter(function(s){return v5Bool_(s.Aktiv);}).length;
  });
  const selected=rounds[0];
  const bySet=new Map();
  selected.forEach(function(s){
    const n=Number(s.Satz_Nr);if(!Number.isInteger(n)||n<1)return;
    const old=bySet.get(n);
    if(!old || (v5Bool_(s.Aktiv)&&!v5Bool_(old.Aktiv)) ||
      (v5Bool_(s.Aktiv)===v5Bool_(old.Aktiv)&&latestDate([s])>=latestDate([old])))bySet.set(n,s);
  });
  const dates=selected.map(function(s){return v5Date_(s.Datum);}).filter(Boolean).sort(function(a,b){return b-a;});
  return {week:latestWeek,date:dates.length?v5Iso_(dates[0]):'',sets:[...bySet.values()].sort(function(a,b){return Number(a.Satz_Nr)-Number(b.Satz_Nr);}).map(function(s){return {set:Number(s.Satz_Nr),weight:v5Number_(s.Gewicht_kg),reps:v5Number_(s.Wiederholungen),rir:v5Number_(s.RIR)};})};
}

function sessionStatusV73_(sessions,week,unit) {
  const matches=(sessions||[]).filter(function(s){return Number(s.Woche)===Number(week)&&String(s.Einheit)===String(unit);});
  if(!matches.length)return '';
  return matches.some(function(s){return String(s.Status||'').trim().toUpperCase()==='ABGESCHLOSSEN';})?'ABGESCHLOSSEN':'IN_BEARBEITUNG';
}

function statusForWeekV5_(plan,sets,week,sessions,idx) {
  const rows=[];plan.filter(function(p){return Number(p.Woche)===Number(week)&&v5Bool_(p.Aktiv);}).forEach(function(p){const m=(idx?(idx.byWeekUnit.get(Number(week)+'|'+String(p.Einheit))||[]):sets).filter(function(s){return v5Bool_(s.Aktiv)&&Number(s.Woche)===Number(week)&&String(s.Einheit)===String(p.Einheit)&&samePlanPositionV76_(s,p)&&String(s.Uebung_ID)===String(p.Uebung_ID);});const nums=new Set(m.map(function(s){return Number(s.Satz_Nr);}).filter(function(n){return isFinite(n)&&n>=1;}));let done=true;for(let i=1;i<=Number(p.Saetze_SOLL);i++)if(!nums.has(i))done=false;const dates=m.map(function(s){return v5Date_(s.Datum);}).filter(Boolean).sort(function(a,b){return b-a;});rows.push({Woche:Number(week),Einheit:String(p.Einheit),Position:Number(p.Position),Plan_ID:String(p.Plan_ID),Uebung:String(p.Uebung),Saetze_SOLL:Number(p.Saetze_SOLL),Saetze_erfasst:nums.size,Status_Uebung:done?'ABGESCHLOSSEN':(nums.size?'UNVOLLSTAENDIG':'OFFEN'),Status_Einheit:'',Letztes_Datum:dates.length?dates[0]:null,Qualitaetsflags:String(p.Qualitaetsflags||'')});});
  [...new Set(rows.map(function(r){return r.Einheit;}))].forEach(function(u){const ur=rows.filter(function(r){return r.Einheit===u;});const done=ur.length&&ur.every(function(r){return r.Status_Uebung==='ABGESCHLOSSEN';});ur.forEach(function(r){r.Status_Einheit=sessionStatusV73_(sessions,week,u)==='ABGESCHLOSSEN'?'ABGESCHLOSSEN':(done?'ABGESCHLOSSEN':(ur.some(function(x){return x.Saetze_erfasst>0;})?'IN_BEARBEITUNG':'OFFEN'));});});return rows;
}

function ensureSessionStructureV51_(ss) {
  let sh = ss.getSheetByName('Trainingssessions');
  if (!sh) {
    sh = ss.insertSheet('Trainingssessions');
    sh.getRange(1,1,1,SESSION_HEADERS_V51.length).setValues([SESSION_HEADERS_V51]);
    styleHeaderV5_(sh.getRange(1,1,1,SESSION_HEADERS_V51.length));
    sh.setFrozenRows(1);
  } else {
    const headers = headersV5_(sh);
    SESSION_HEADERS_V51.forEach(function(h){if(headers.indexOf(h)<0)sh.getRange(1,sh.getLastColumn()+1).setValue(h);});
  }
  const sets = requireSheetV5_(ss,'Trainingssaetze');
  if (headersV5_(sets).indexOf('Session_ID')<0) sets.getRange(1,sets.getLastColumn()+1).setValue('Session_ID');
  const fb = requireSheetV5_(ss,'Trainingsfeedback');
  if (headersV5_(fb).indexOf('Session_ID')<0) fb.getRange(1,fb.getLastColumn()+1).setValue('Session_ID');
}

function sessionsV51_(ss){return readObjectsV5_(ss,'Trainingssessions');}

function getSessionV51_(ss,id) { const s=sessionsV51_(ss).find(function(x){return String(x.Session_ID)===String(id);});if(!s)throw new Error('Session nicht gefunden. Bitte neu Ã¶ffnen.');return s; }

function openSessionV51(unit,selectedWeek) {
  const ss=installedSpreadsheetV5_();
  const state=trainingStateV5_(ss,selectedWeek);
  if(!state.units.some(function(x){return x.code===unit;}))throw new Error('Einheit ist in dieser Woche nicht im Trainingsplan vorhanden.');
  const id=withLockV5_(function(){
    ensureSessionStructureV51_(ss);
    const active=sessionsV51_(ss).filter(function(x){return Number(x.Woche)===Number(state.week)&&String(x.Einheit)===String(unit)&&String(x.Status)==='IN_BEARBEITUNG';});
    if(active.length)return String(active[active.length-1].Session_ID);
    const newId=Utilities.getUuid();
    appendObjectsV5_(ss,'Trainingssessions',[{Session_ID:newId,Woche:state.week,Einheit:unit,Beginn:new Date(),Status:'IN_BEARBEITUNG',Aktualisiert:new Date()}]);
    return newId;
  });
  return {sessionId:id,state:trainingStateV5_(ss,state.week)};
}

function getSessionSummaryV51(sessionId){return sessionSummaryV51_(installedSpreadsheetV5_(),sessionId);}

function sessionSummaryV51_(ss,id,snap){
 const s=snap?(snap.sessions.find(function(x){return String(x.Session_ID)===String(id);})||getSessionV51_(ss,id)):getSessionV51_(ss,id), all=snap?snap.sets:readObjectsV5_(ss,'Trainingssaetze'), plan=(snap?snap.plan:readObjectsV5_(ss,'Trainingsplan_Coach')).filter(function(p){return Number(p.Woche)===Number(s.Woche)&&String(p.Einheit)===String(s.Einheit)&&v5Bool_(p.Aktiv);});
 const sets=all.filter(function(x){return v5Bool_(x.Aktiv)&&String(x.Session_ID||'')===String(id);});
 const exercises=plan.sort(function(a,b){return Number(a.Position)-Number(b.Position);}).map(function(p){
  const data=sets.filter(function(x){return samePlanPositionV76_(x,p)&&String(x.Uebung_ID)===String(p.Uebung_ID);});
  return {name:String(p.Uebung),planId:String(p.Plan_ID),planned:Number(p.Saetze_SOLL),actual:data.length,completed:data.length>0,volume:v5Round_(sumV5_(data.map(function(x){return v5Number_(x.Volumen_kg);})),1)||0};
 });
 const volume=v5Round_(sumV5_(sets.map(function(x){return x.Volumen_kg;})),1)||0;
 return {sessionId:id,week:Number(s.Woche),unit:String(s.Einheit),status:String(s.Status),start:s.Beginn instanceof Date?s.Beginn.toISOString():String(s.Beginn),end:s.Ende instanceof Date?s.Ende.toISOString():'',durationMin:s.Dauer_min||null,exercises:exercises,plannedSets:exercises.reduce(function(n,x){return n+x.planned;},0),actualSets:sets.length,volume:volume,doneExercises:exercises.filter(function(x){return x.completed;}).length,feedback:String(s.Feedback||'')};
}

/** Save semantics: append new revision first, then deactivate previous versions.
 * requestId is stable for repeated identical browser requests, preventing duplicates.
 * H4: Notiz wird vor dem Vergleich bereinigt, damit Wiederholungen idempotent bleiben. */
function saveExerciseV51(payload){
  if(!payload||!payload.sessionId||!payload.planId)throw new Error('Session oder Ãbung fehlt. Bitte Trainingsansicht neu laden.');
  const requestId=String(payload.requestId||'');
  if(requestId&&!/^[A-Za-z0-9_-]{10,100}$/.test(requestId))throw new Error('UngÃ¼ltige Speicherkennung. Bitte Seite neu Ã¶ffnen.');
  const keyPrefix=requestId?'SV718-'+requestId+'-':'';
  const saved=withLockV5_(function(){
    const ss=installedSpreadsheetV5_(),session=getSessionV51_(ss,payload.sessionId);
    if(String(session.Status)!=='IN_BEARBEITUNG')throw new Error('Abgeschlossene Session erst wieder Ã¶ffnen, bevor du sie bearbeitest.');
    const plan=readObjectsV5_(ss,'Trainingsplan_Coach').find(function(p){return String(p.Plan_ID)===String(payload.planId)&&Number(p.Woche)===Number(session.Woche)&&String(p.Einheit)===String(session.Einheit)&&v5Bool_(p.Aktiv);});
    if(!plan){
      Logger.log('V7.18 PLAN_MISMATCH session='+String(session.Session_ID)+' week='+session.Woche+' unit='+session.Einheit+' plan='+String(payload.planId));
      throw new Error('Trainingsplan wurde geÃ¤ndert oder die Auswahl ist veraltet. Bitte Trainingsansicht neu laden.');
    }
    if(!Array.isArray(payload.sets)||payload.sets.length<1||payload.sets.length>20)throw new Error('Zwischen 1 und 20 SÃ¤tze eingeben.');
    const rawRir=payload.rir==null?'':String(payload.rir).trim(),rir=rawRir?v5Number_(rawRir):null;
    if(rawRir&&(rir==null||rir<0||rir>10))throw new Error('RIR muss zwischen 0 und 10 liegen.');
    const noteText=safeTextV5_(String(payload.note||'').slice(0,2000));
    const now=new Date(),rows=payload.sets.map(function(item,i){
      const rawWeight=item.weight==null?'':String(item.weight).trim(),kg=rawWeight?v5Number_(rawWeight):null,reps=v5Number_(item.reps);
      if(rawWeight&&kg==null)throw new Error('Satz '+(i+1)+': UngÃ¼ltiges Gewicht.');
      if(reps==null||reps<1||reps>100||Math.floor(reps)!==reps)throw new Error('Satz '+(i+1)+': Wiederholungen mÃ¼ssen ganze Zahlen von 1 bis 100 sein.');
      if(kg!=null&&(kg<0||kg>1000))throw new Error('Satz '+(i+1)+': Gewicht auÃerhalb 0 bis 1000 kg.');
      return {Record_ID:keyPrefix?keyPrefix+(i+1):Utilities.getUuid(),Datum:now,Woche:Number(plan.Woche),Einheit:String(plan.Einheit),Uebung_ID:String(plan.Uebung_ID),Uebung:String(plan.Uebung),Muskelgruppe:String(plan.Muskelgruppe||''),Satz_Nr:i+1,Gewicht_kg:kg,Wiederholungen:reps,RIR:rir,Notiz:noteText,Quelle:'WEBAPP_V718',Datumstyp:'TATSAECHLICH_ERFASST',Qualitaetsflags:kg==null?'GEWICHT_LEER_ODER_KOERPERGEWICHT':'',Aktiv:true,Volumen_kg:kg==null?null:v5Round_(kg*reps,2),Position:Number(plan.Position),Session_ID:String(session.Session_ID),Planposition_ID:String(plan.Planposition_ID||'')};
    });
    const sheet=requireSheetV5_(ss,'Trainingssaetze'),headers=headersV5_(sheet),map=headerMapV5_(headers);
    if(['Session_ID','Aktiv','Planposition_ID','Record_ID','Woche','Einheit','Position','Uebung_ID','Quelle','Qualitaetsflags'].some(function(k){return map[k]===undefined;}))throw new Error('Tab Trainingssaetze: notwendige Spalte fehlt.');
    const count=sheet.getLastRow()-1;
    const existing=count>0?sheet.getRange(2,1,count,headers.length).getValues():[];
    const candidates=[],own=[];
    existing.forEach(function(r,i){
      const id=String(r[map.Record_ID]||'');
      if(keyPrefix&&id.indexOf(keyPrefix)===0){
        if(String(r[map.Session_ID])!==String(session.Session_ID)||Number(r[map.Woche])!==Number(plan.Woche)||
           String(r[map.Einheit])!==String(plan.Einheit)||String(r[map.Uebung_ID])!==String(plan.Uebung_ID)||
           !samePlanPositionV76_({Position:r[map.Position],Uebung_ID:r[map.Uebung_ID],Planposition_ID:r[map.Planposition_ID]},plan))
           throw new Error('Speicherkennung gehÃ¶rt bereits zu einer anderen Ãbung. Bitte Seite neu laden.');
        const setNumber=Number(r[map.Satz_Nr]),expected=rows[setNumber-1];
        if(!expected||v5Number_(r[map.Gewicht_kg])!==expected.Gewicht_kg||
           v5Number_(r[map.Wiederholungen])!==expected.Wiederholungen||
           v5Number_(r[map.RIR])!==expected.RIR||String(r[map.Notiz]||'')!==expected.Notiz)
           throw new Error('Speicherkennung wurde mit anderen Satzwerten wiederverwendet. Bitte Seite neu laden.');
        own.push({row:i+2,active:v5Bool_(r[map.Aktiv])});
      }
      if(!v5Bool_(r[map.Aktiv])||Number(r[map.Woche])!==Number(plan.Woche)||String(r[map.Einheit])!==String(plan.Einheit)||
         !samePlanPositionV76_({Position:r[map.Position],Uebung_ID:r[map.Uebung_ID],Planposition_ID:r[map.Planposition_ID]},plan)||
         String(r[map.Uebung_ID])!==String(plan.Uebung_ID))return;
      const matchingSession=String(r[map.Session_ID]||'')===String(session.Session_ID);
      const legacy=String(r[map.Quelle])==='WEBAPP'&&!r[map.Session_ID];
      if((matchingSession||legacy)&&(!keyPrefix||id.indexOf(keyPrefix)!==0))candidates.push({index:i+2,flag:String(r[map.Qualitaetsflags]||'')});
    });
    if(own.length&&own.length!==rows.length)throw new Error('UnvollstÃ¤ndige frÃ¼here Speicherung erkannt. Bitte DatensÃ¤tze prÃ¼fen, bevor die Ãbung erneut gespeichert wird.');
    if(own.length&&own.every(function(x){return !x.active;})){
      return {sessionId:String(session.Session_ID),week:Number(session.Woche)};
    }
    if(own.length&&own.some(function(x){return !x.active;}))
      throw new Error('WidersprÃ¼chlicher Status einer frÃ¼heren Speicherung. Bitte vorhandene SÃ¤tze prÃ¼fen.');
    if(!own.length)appendObjectsV5_(ss,'Trainingssaetze',rows);
    if(candidates.length){
      sheet.getRangeList(candidates.map(function(c){return sheet.getRange(c.index,map.Aktiv+1).getA1Notation();})).setValue(false);
      candidates.forEach(function(c){sheet.getRange(c.index,map.Qualitaetsflags+1).setValue((c.flag?c.flag+' | ':'')+'ERSETZT_V718');});
    }
    markReportsDirtyV54_(true);
    return {sessionId:String(session.Session_ID),week:Number(session.Woche)};
  });
  try{scheduleOneShotUpdateV713_();}catch(error){Logger.log('V7.18: Synchronisationsplanung: '+String(error));}
  const ss=installedSpreadsheetV5_(),snap=readSnapshotV7203_(ss);
  return {ok:true,summary:sessionSummaryV51_(ss,saved.sessionId,snap),state:trainingStateV5_(ss,saved.week,snap)};
}

function finishSessionV51(payload){
 return withLockV5_(function(){
  const ss=installedSpreadsheetV5_(),session=getSessionV51_(ss,payload.sessionId);
  if(String(session.Status)!=='IN_BEARBEITUNG')throw new Error('Training wurde bereits abgeschlossen.');
  const summary=sessionSummaryV51_(ss,session.Session_ID);
  if(!summary.actualSets)throw new Error('Ohne gespeicherte SÃ¤tze kann das Training nicht abgeschlossen werden.');
  const checks=['effort','energy','satisfaction'].map(function(key){return v5Number_(payload[key]);});
  if(checks.some(function(n){return n==null||n<1||n>5||Math.floor(n)!==n}))throw new Error('Anstrengung, Energie und Zufriedenheit von 1 bis 5 angeben.');
  const end=new Date(),beg=session.Beginn instanceof Date?session.Beginn:v5Date_(session.Beginn),duration=beg?Math.max(0,Math.round((end-beg)/60000)):null;
  const sh=requireSheetV5_(ss,'Trainingssessions'),h=headersV5_(sh),map=headerMapV5_(h),records=sh.getRange(2,1,sh.getLastRow()-1,h.length).getValues(),index=records.findIndex(function(r){return String(r[map.Session_ID])===String(session.Session_ID);});
  if(index<0)throw new Error('Session-Datensatz fehlt.');
  const row=records[index];
  const note=safeTextV5_(String(payload.note||'').slice(0,2000));
  [['Ende',end],['Status','ABGESCHLOSSEN'],['Dauer_min',duration],['Anstrengung',checks[0]],['Energie',checks[1]],['Zufriedenheit',checks[2]],['Feedback',note],['Aktualisiert',end]].forEach(function(pair){row[map[pair[0]]]=pair[1];});
  sh.getRange(index+2,1,1,h.length).setValues([row]);
  upsertV5_(ss,'Trainingsfeedback','Session_ID',session.Session_ID,{Datum:end,Woche:session.Woche,Einheit:session.Einheit,Session_RIR:checks[0],Trainingslust:checks[1],Bewertung:note,Quelle:'WEBAPP_V51',Session_ID:session.Session_ID});
  markReportsDirtyV54_();
  return sessionSummaryV51_(ss,session.Session_ID);
 });
}

function reopenSessionV51(sessionId){
 return withLockV5_(function(){
  const ss=installedSpreadsheetV5_(),s=getSessionV51_(ss,sessionId),sh=requireSheetV5_(ss,'Trainingssessions'),h=headersV5_(sh),map=headerMapV5_(h),rows=sh.getRange(2,1,sh.getLastRow()-1,h.length).getValues();
  const idx=rows.findIndex(function(x){return String(x[map.Session_ID])===String(sessionId);});if(idx<0)throw new Error('Session fehlt');
  rows[idx][map.Status]='IN_BEARBEITUNG';sh.getRange(idx+2,1,1,h.length).setValues([rows[idx]]);
  return {state:trainingStateV5_(ss,s.Woche),sessionId:sessionId};
 });
}

function recentSessionsV51(unit){
 const ss=installedSpreadsheetV5_();
 if(!ss.getSheetByName('Trainingssessions'))return [];
 return sessionsV51_(ss).filter(function(s){return !unit||String(s.Einheit)===String(unit);})
   .sort(function(a,b){return new Date(b.Beginn)-new Date(a.Beginn);})
   .slice(0,10).map(function(s){return {sessionId:String(s.Session_ID),unit:String(s.Einheit),week:Number(s.Woche),status:String(s.Status),begin:s.Beginn instanceof Date?Utilities.formatDate(s.Beginn,V5.TZ,'dd.MM.yyyy HH:mm'):String(s.Beginn)};});
}

function repsTargetV52_(value) {
  if(value instanceof Date && !isNaN(value.getTime())) {
    const a=value.getMonth()+1,b=value.getDate();
    return a<=b ? String(a)+'-'+String(b) : String(b)+'-'+String(a);
  }
  const str=String(value==null?'':value).trim();
  const m=str.match(/^\w{3}\s+\w{3}\s+\d+\s+\d{4}/);
  if(m){const d=new Date(str);if(!isNaN(d.getTime()))return repsTargetV52_(d);}
  const iso=str.match(/^\d{4}-(\d{2})-(\d{2})/);
  if(iso)return String(Math.min(+iso[1],+iso[2]))+'-'+String(Math.max(+iso[1],+iso[2]));
  return str;
}

function ensurePlanWeekV62_(ss, requestedWeek) {
  const target=Number(requestedWeek);
  if(!Number.isInteger(target)||target<1||target>10000)throw new Error('Trainingswoche muss zwischen 1 und 10000 liegen.');
  const plan=readObjectsV5_(ss,'Trainingsplan_Coach');
  if(!plan.length)return {created:0,week:target,reason:'NO_PLAN'};
  const existingWeeks=[...new Set(plan.map(p=>Number(p.Woche)).filter(w=>Number.isInteger(w)&&w>=1))].sort((a,b)=>a-b);
  let lastWeek=existingWeeks[existingWeeks.length-1];
  if(target<=lastWeek)return {created:0,week:target,reason:'EXISTING_OR_PAST'};
  if(target-lastWeek>104)throw new Error('Maximal 104 neue Wochen je Vorgang. Bitte zuerst einen nÃ¤heren Zeitraum wÃ¤hlen.');
  const template=plan.filter(p=>Number(p.Woche)===lastWeek);
  if(!template.length)throw new Error('Keine gÃ¼ltige Vorlage fÃ¼r die folgende Woche.');
  const newRows=[];
  for(let w=lastWeek+1;w<=target;w++) {
    template.forEach(function(old){
      const row=Object.assign({},old);row.Woche=w;row.Plan_ID='P-'+Utilities.getUuid();
      newRows.push(row);
    });
  }
  appendObjectsV5_(ss,'Trainingsplan_Coach',newRows);
  markReportsDirtyV54_();
  return {created:newRows.length,from:lastWeek+1,to:target,week:target};
}

function extendPlanThroughWeekV62_(week) {
  return withLockV5_(function(){return ensurePlanWeekV62_(installedSpreadsheetV5_(),week);});
}

function requestedWeekV62_(ss,week) {
  const selected=week==null||week===''?v5Number_(getConfigV5_(ss,'Aktive_Woche_Override')):Number(week);
  const effective=selected==null?weekForDateV5_(new Date(),getConfigV5_(ss,'Startdatum')):selected;
  return Math.max(1,Math.floor(effective||1));
}

/** M10 (V7.20.1): Ein lesender Aufruf legt hoechstens EINE neue Woche an.
 * Der Clientparameter kann den Plan nicht mehr um bis zu 104 Wochen erweitern. */
function ensurePlanWeekWhenNeededV718_(ss,target,snap){
  const plan=snap?snap.plan:readObjectsV5_(ss,'Trainingsplan_Coach');
  const maxWeek=Math.max(0,...plan.map(function(p){return Number(p.Woche)||0;}));
  if(maxWeek>0&&target>maxWeek){
    const r=withLockV5_(function(){return ensurePlanWeekV62_(ss,Math.min(target,maxWeek+1));});
    return !!(r&&r.created);
  }
  return false;
}
function getTrainingStateV52(week) {
  const ss=installedSpreadsheetV5_();
  let snap=readSnapshotV7203_(ss);
  const target=(week==null||week==='')?recommendedWeekV76_(ss,snap):requestedWeekV62_(ss,week);
  if(ensurePlanWeekWhenNeededV718_(ss,target,snap))snap=readSnapshotV7203_(ss);
  const state=trainingStateV5_(ss,target,snap);
  state.maxWeek=Math.max(state.maxWeek,target+1);
  return state;
}
function openSessionV52(unit,week){
  const ss=installedSpreadsheetV5_(),target=requestedWeekV62_(ss,week);
  ensurePlanWeekWhenNeededV718_(ss,target);
  return openSessionV51(unit,target);
}

function historyDataV52_(ss,setsIn) {
 const sets=(setsIn||readObjectsV5_(ss,'Trainingssaetze')).filter(function(x){return v5Bool_(x.Aktiv)&&Number(x.Woche)>0&&Number(x.Satz_Nr)>0;});
 const grouped={};
 sets.forEach(function(s){
  const key=String(s.Einheit)+'|'+String(s.Uebung_ID)+'|'+Number(s.Woche);
  const g=grouped[key]||(grouped[key]={week:Number(s.Woche),unit:String(s.Einheit),exercise:String(s.Uebung_ID),volume:0,hasVolume:false});
  const v=v5Number_(s.Volumen_kg);
  if(v!=null){g.volume+=v;g.hasVolume=true;}
 });
 const byExercise={};Object.keys(grouped).forEach(function(k){const g=grouped[k],key=g.unit+'|'+g.exercise;(byExercise[key]||(byExercise[key]=[])).push(g);});
 const trend={};Object.keys(byExercise).forEach(function(key){
  const arr=byExercise[key].sort(function(a,b){return a.week-b.week;});
  arr.forEach(function(g,i){const prev=i>0?arr[i-1]:null;let pct=null,label='â';
   if(prev&&g.hasVolume&&prev.hasVolume&&prev.volume>0){pct=Math.round((g.volume/prev.volume-1)*1000)/10;label=pct>2?'â':pct< -2?'â':'â';}
   trend[key+'|'+g.week]={label:label,pct:pct};
  });
 });
 return sets.sort(function(a,b){return Number(a.Woche)-Number(b.Woche)||String(a.Einheit).localeCompare(String(b.Einheit))||Number(a.Position)-Number(b.Position)||Number(a.Satz_Nr)-Number(b.Satz_Nr);}).map(function(s){
  const tr=trend[String(s.Einheit)+'|'+String(s.Uebung_ID)+'|'+Number(s.Woche)]||{label:'â',pct:null};
  return {week:Number(s.Woche),unit:String(s.Einheit),exercise:String(s.Uebung),exerciseId:String(s.Uebung_ID),position:Number(s.Position),set:Number(s.Satz_Nr),weight:v5Number_(s.Gewicht_kg),reps:v5Number_(s.Wiederholungen),rir:v5Number_(s.RIR),date:v5Iso_(s.Datum),sessionId:String(s.Session_ID||''),source:String(s.Quelle||''),volume:v5Number_(s.Volumen_kg),trend:tr.label,trendPct:tr.pct};
 });
}

function getTrainingHistoryV52(filters){
 const ss=installedSpreadsheetV5_(),f=filters||{};
 return historyDataV52_(ss).filter(function(x){return (!f.week||Number(f.week)===x.week)&&(!f.unit||String(f.unit)===x.unit)&&(!f.exerciseId||String(f.exerciseId)===x.exerciseId);});
}

function getHistoryAppUrlV53() {
  const url = ScriptApp.getService().getUrl();
  if (!url) return '';
  return url + (url.indexOf('?') === -1 ? '?' : '&') + 'view=history';
}

function getSessionExerciseRowsV74(sessionId,planId) {
  const ss=installedSpreadsheetV5_();
  const session=getSessionV51_(ss,sessionId);
  const plan=readObjectsV5_(ss,'Trainingsplan_Coach').find(function(p){
    return String(p.Plan_ID)===String(planId)&&Number(p.Woche)===Number(session.Woche)&&String(p.Einheit)===String(session.Einheit);
  });
  if(!plan){
    Logger.log('V7.18 EXERCISE_MISMATCH session='+String(sessionId)+' week='+session.Woche+' unit='+session.Einheit+' plan='+String(planId));
    throw new Error('Die Ãbung passt nicht mehr zur geÃ¶ffneten Session. Bitte Trainingsansicht neu laden.');
  }
  const matching=readObjectsV5_(ss,'Trainingssaetze').filter(function(s){
    return v5Bool_(s.Aktiv)&&String(s.Session_ID||'')===String(sessionId)&&
      Number(s.Woche)===Number(session.Woche)&&String(s.Einheit)===String(session.Einheit)&&
      String(s.Uebung_ID)===String(plan.Uebung_ID)&&samePlanPositionV76_(s,plan);
  });
  const byNumber=new Map();
  matching.forEach(function(s){const n=Number(s.Satz_Nr);if(n>=1&&n<=20)byNumber.set(n,s);});
  const sets=Array.from(byNumber.keys()).sort(function(a,b){return a-b;}).map(function(n){
    const s=byNumber.get(n);
    return {set:n,weight:v5Number_(s.Gewicht_kg),reps:v5Number_(s.Wiederholungen),rir:v5Number_(s.RIR),note:String(s.Notiz||'')};
  });
  return {sessionId:String(sessionId),planId:String(planId),sets:sets,ignoredOtherSessions:true};
}

function samePlanPositionV76_(set,plan){
  const a=String(set.Planposition_ID||''),b=String(plan.Planposition_ID||'');
  if(a&&b)return a===b;
  return Number(set.Position)===Number(plan.Position)&&String(set.Uebung_ID)===String(plan.Uebung_ID);
}

/** M7 (V7.20.1): Trainer-importierte Saetze (TRAINER_V719) zaehlen ebenfalls als Trainingsfortschritt. */
function weekDecisionV76_(plan,sets,sessions,override,idx){
  const touched=[];
  (sessions||[]).forEach(s=>{if(String(s.Status||'')==='ABGESCHLOSSEN')touched.push(Number(s.Woche));});
  (sets||[]).forEach(s=>{const src=String(s.Quelle||'');if(v5Bool_(s.Aktiv)&&(src.startsWith('WEBAPP')||src==='TRAINER_V719'))touched.push(Number(s.Woche));});
  const last=Math.max(0,...touched.filter(w=>Number.isInteger(w)&&w>0));
  const base=Math.max(1,last,Number.isInteger(override)&&override>0?override:1);
  const unitCodes=unitCodesV65_(plan,base);
  if(!unitCodes.length)return base;
  const status=statusForWeekV5_(plan,sets,base,sessions||[],idx);
  const allDone=unitCodes.every(u=>status.some(r=>String(r.Einheit)===String(u)&&r.Status_Einheit==='ABGESCHLOSSEN'));
  return allDone?base+1:base;
}

function recommendedWeekV76_(ss,snap){
  snap=snap||readSnapshotV7203_(ss);
  const raw=v5Number_(getConfigV5_(ss,'Aktive_Woche_Override'));
  return weekDecisionV76_(snap.plan,snap.sets,snap.sessions,raw==null?null:Math.floor(raw),snap.idx);
}


// =================== Coach.gs ===================

/** H2 (V7.20.1): Alle mutierenden Hilfsfunktionen sind jetzt privat (Suffix _) und
 * damit nicht per google.script.run aufrufbar. Zugriff ueber Tabellenmenue (UI_*)
 * oder ueber token-geschuetzte COACH_*-Funktionen. */
function savePlanExerciseV6_(planId,updates) {
  return withLockV5_(function(){
    if(!updates||typeof updates!=='object')throw new Error('Keine Ãnderungen.');
    const allowed=['Uebung','Muskelgruppe','Saetze_SOLL','Wdh_SOLL','Gewicht_SOLL_kg','RIR_SOLL','Technik','Plan_Notiz','Aktiv'];
    const sh=requireSheetV5_(installedSpreadsheetV5_(),'Trainingsplan_Coach');
    const headers=headersV5_(sh),h=headerMapV5_(headers),rows=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,headers.length).getValues():[];
    const index=rows.findIndex(function(row){return String(row[h.Plan_ID])===String(planId);});
    if(index<0)throw new Error('Plan-ID nicht gefunden.');
    const row=rows[index].slice();
    Object.keys(updates).forEach(function(key){
      if(allowed.indexOf(key)<0)throw new Error('Nicht bearbeitbares Feld: '+key);
      if(h[key]===undefined)throw new Error('Spalte fehlt: '+key);
      row[h[key]]=cellV7201_(key,updates[key]);
    });
    if(v5Bool_(row[h.Aktiv])&&(!v5Number_(row[h.Saetze_SOLL])||!String(row[h.Wdh_SOLL]||'').trim()))throw new Error('Aktive Ãbung benÃ¶tigt Satzanzahl und Wiederholungsziel.');
    sh.getRange(index+2,1,1,headers.length).setValues([row]);
    markReportsDirtyV54_();syncFormUnitChoicesSafeV712_();
    return {planId:String(planId),status:'SAVED'};
  });
}

function addPlanExerciseV6_(info) {
  return withLockV5_(function(){
    if(!info||!Number.isInteger(Number(info.Woche))||Number(info.Woche)<1||!validUnitV65_(info.Einheit))throw new Error('Woche oder Einheit ungÃ¼ltig.');
    if(!String(info.Uebung||'').trim()||!v5Number_(info.Saetze_SOLL)||!String(info.Wdh_SOLL||'').trim())throw new Error('Ãbung, SÃ¤tze und Wiederholungsziel erforderlich.');
    const ss=installedSpreadsheetV5_(),plan=readObjectsV5_(ss,'Trainingsplan_Coach');
    const own=plan.filter(function(p){return Number(p.Woche)===Number(info.Woche)&&String(p.Einheit)===String(info.Einheit);});
    const position=info.Position!=null?Number(info.Position):1+Math.max(0,...own.map(function(p){return Number(p.Position)||0;}));
    if(own.some(function(p){return Number(p.Position)===position}))throw new Error('Ãbungsposition bereits vergeben.');
    const data=Object.assign({},info,{Plan_ID:'P-'+Utilities.getUuid(),Uebung_ID:'E-'+Utilities.getUuid(),Planposition_ID:'PP-'+Utilities.getUuid(),Position:position,Aktiv:true});
    appendObjectsV5_(ss,'Trainingsplan_Coach',[data]);markReportsDirtyV54_();syncFormUnitChoicesSafeV712_();
    return {planId:data.Plan_ID,status:'ADDED'};
  });
}

function copyPlanWeekV6_(fromWeek,toWeek,overwrite) {
  return withLockV5_(function(){
    fromWeek=Number(fromWeek);toWeek=Number(toWeek);
    if(!Number.isInteger(fromWeek)||!Number.isInteger(toWeek)||fromWeek<1||toWeek<1||fromWeek===toWeek)throw new Error('Wochen ungÃ¼ltig.');
    const ss=installedSpreadsheetV5_(),rows=readObjectsV5_(ss,'Trainingsplan_Coach');
    const source=rows.filter(function(p){return Number(p.Woche)===fromWeek;});
    const destination=rows.filter(function(p){return Number(p.Woche)===toWeek;});
    if(!source.length)throw new Error('Quellwoche ohne Ãbungsplan.');
    if(destination.length)throw new Error('Zielwoche enthÃ¤lt bereits Ãbungen. Bitte zuerst gezielt bearbeiten oder eine leere Woche auswÃ¤hlen. Kein automatisches Ãberschreiben.');
    const newRows=source.map(function(p){const o=Object.assign({},p);o.Woche=toWeek;o.Plan_ID='P-'+Utilities.getUuid();return o;});
    appendObjectsV5_(ss,'Trainingsplan_Coach',newRows);markReportsDirtyV54_();syncFormUnitChoicesSafeV712_();
    return {week:toWeek,copied:newRows.length};
  });
}

function reopenTrainingSessionV6_(sessionId){return reopenSessionV51(sessionId);}

function updateSessionMetadataV6_(sessionId, changes) {
  return withLockV5_(function() {
    const ss=installedSpreadsheetV5_(), sh=requireSheetV5_(ss,'Trainingssessions');
    const headers=headersV5_(sh), h=headerMapV5_(headers);
    if(!changes||typeof changes!=='object')throw new Error('Keine Ãnderungen Ã¼bergeben.');
    const allowed=['Feedback','Anstrengung','Energie','Zufriedenheit','Dauer_min'];
    const rows=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,headers.length).getValues():[];
    const i=rows.findIndex(function(r){return String(r[h.Session_ID])===String(sessionId);});
    if(i<0)throw new Error('Session nicht gefunden.');
    const row=rows[i];
    Object.keys(changes).forEach(function(k){
      if(allowed.indexOf(k)<0)throw new Error('Feld nicht verÃ¤nderbar: '+k);
      if(h[k]===undefined)throw new Error('Spalte fehlt: '+k);
      if(k!=='Feedback'&&(v5Number_(changes[k])==null||v5Number_(changes[k])<0))throw new Error('UngÃ¼ltiger numerischer Wert: '+k);
      row[h[k]]=k==='Feedback'?safeTextV5_(changes[k]):changes[k];
    });
    if(h.Aktualisiert!==undefined)row[h.Aktualisiert]=new Date();
    sh.getRange(i+2,1,1,headers.length).setValues([row]);
    markReportsDirtyV54_();
    return {sessionId:String(sessionId),status:'UPDATED'};
  });
}

function moveSessionV6_(sessionId,targetWeek,targetUnit) {
  return withLockV5_(function(){
    const ss=installedSpreadsheetV5_(), sh=requireSheetV5_(ss,'Trainingssessions');
    targetWeek=Number(targetWeek);targetUnit=String(targetUnit);
    if(!Number.isInteger(targetWeek)||targetWeek<1||!validUnitV65_(targetUnit))throw new Error('Zielwoche oder Einheit ungÃ¼ltig.');
    const plan=readObjectsV5_(ss,'Trainingsplan_Coach').filter(function(p){return Number(p.Woche)===targetWeek&&String(p.Einheit)===targetUnit&&v5Bool_(p.Aktiv);});
    if(!plan.length)throw new Error('Ziel hat keinen aktiven Trainingsplan.');
    const headers=headersV5_(sh),h=headerMapV5_(headers),rows=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,headers.length).getValues():[];
    const idx=rows.findIndex(function(r){return String(r[h.Session_ID])===String(sessionId);});
    if(idx<0)throw new Error('Session nicht gefunden.');
    const original=rows[idx];
    if(Number(original[h.Woche])===targetWeek&&String(original[h.Einheit])===targetUnit)return {status:'UNCHANGED'};
    const existing=rows.find(function(r){return String(r[h.Session_ID])!==String(sessionId)&&Number(r[h.Woche])===targetWeek&&String(r[h.Einheit])===targetUnit&&String(r[h.Status])==='IN_BEARBEITUNG';});
    if(existing)throw new Error('Ziel enthÃ¤lt eine andere offene Session.');
    const sets= requireSheetV5_(ss,'Trainingssaetze'),hs=headersV5_(sets),ms=headerMapV5_(hs);
    const setsRows=sets.getLastRow()>1?sets.getRange(2,1,sets.getLastRow()-1,hs.length).getValues():[];
    const selected=[];
    setsRows.forEach(function(r,i){if(String(r[ms.Session_ID])===String(sessionId))selected.push({row:i+2,data:r});});
    const targetIds=new Set(plan.map(function(p){return String(p.Planposition_ID||p.Uebung_ID);}));
    if(selected.some(function(x){return !targetIds.has(String(ms.Planposition_ID!==undefined&&x.data[ms.Planposition_ID]||x.data[ms.Uebung_ID]));})){
      throw new Error('Eine oder mehrere Ãbungen fehlen im Zielplan. Zuerst den Zielplan angleichen.');
    }
    selected.forEach(function(x){
      const match=plan.find(function(p){return String(p.Planposition_ID||p.Uebung_ID)===String(ms.Planposition_ID!==undefined&&x.data[ms.Planposition_ID]||x.data[ms.Uebung_ID]);});
      sets.getRange(x.row,ms.Woche+1).setValue(targetWeek);
      sets.getRange(x.row,ms.Einheit+1).setValue(targetUnit);
      if(ms.Position!==undefined)sets.getRange(x.row,ms.Position+1).setValue(Number(match.Position));
    });
    original[h.Woche]=targetWeek;original[h.Einheit]=targetUnit;
    if(h.Aktualisiert!==undefined)original[h.Aktualisiert]=new Date();
    sh.getRange(idx+2,1,1,headers.length).setValues([original]);
    markReportsDirtyV54_();
    return {sessionId:String(sessionId),movedSets:selected.length,status:'MOVED'};
  });
}

function uiPromptV63_(label,example){
  const ui=SpreadsheetApp.getUi();
  const r=ui.prompt(label,example||'',ui.ButtonSet.OK_CANCEL);
  if(r.getSelectedButton()!==ui.Button.OK)throw new Error('Abgebrochen.');
  return String(r.getResponseText()||'').trim();
}

function uiNumV63_(label,minimum){
  const s=uiPromptV63_(label,'Ganze Zahl ab '+minimum);
  const n=Number(s);
  if(!Number.isInteger(n)||n<minimum)throw new Error('UngÃ¼ltige Zahl: '+label);
  return n;
}

function uiRunV63_(fn){
  const ui=SpreadsheetApp.getUi();
  try{const result=fn();ui.alert('Erledigt',typeof result==='string'?result:JSON.stringify(result),ui.ButtonSet.OK);return result;}
  catch(e){ui.alert('Nicht ausgefÃ¼hrt',String(e.message||e),ui.ButtonSet.OK);return null;}
}

function uiSelectedV63_(name,idColumn){
  const sh=SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  if(sh.getName()!==name)throw new Error('Bitte zuerst in den Tab '+name+' wechseln.');
  const r=sh.getActiveRange().getRow();
  if(r<2)throw new Error('Eine Datenzeile ab Zeile 2 auswÃ¤hlen.');
  const h=headerMapV5_(headersV5_(sh));
  if(h[idColumn]===undefined)throw new Error('Spalte fehlt: '+idColumn);
  const id=String(sh.getRange(r,h[idColumn]+1).getValue()||'');
  if(!id)throw new Error('Die ausgewÃ¤hlte Zeile hat noch keine '+idColumn+'.');
  return id;
}

function UI_PLAN_OPEN_V63(){return uiRunV63_(function(){const sh=requireSheetV5_(installedSpreadsheetV5_(),'Trainingsplan_Coach');sh.showSheet();SpreadsheetApp.getActiveSpreadsheet().setActiveSheet(sh);return 'Plan direkt in den Zeilen bearbeiten. FÃ¼r neue Ãbungen: MenÃ¼ â Neue Ãbung hinzufÃ¼gen.';});}

function UI_SESSION_OPEN_V63(){return uiRunV63_(function(){const sh=requireSheetV5_(installedSpreadsheetV5_(),'Trainingssessions');sh.showSheet();SpreadsheetApp.getActiveSpreadsheet().setActiveSheet(sh);return 'FÃ¼r Korrekturen eine Sessionzeile auswÃ¤hlen und die MenÃ¼aktionen verwenden.';});}

function UI_PLAN_ADD_V63(){return uiRunV63_(function(){
  const week=uiNumV63_('Trainingswoche',1),unit=uiPromptV63_('Einheit','Beliebiger Name, z. B. OberkÃ¶rper').trim();
  if(!validUnitV65_(unit))throw new Error('Einheitsname muss 1â80 Zeichen lang sein.');
  const name=uiPromptV63_('Name der Ãbung','Beispiel: BankdrÃ¼cken');
  if(!name)throw new Error('Ãbungsname fehlt.');
  const sets=uiNumV63_('Anzahl geplanter SÃ¤tze',1),reps=uiPromptV63_('Wiederholungen','Beispiel: 8-12');
  if(!reps)throw new Error('Wiederholungsziel fehlt.');
  const rows=readObjectsV5_(installedSpreadsheetV5_(),'Trainingsplan_Coach');
  const own=rows.filter(p=>Number(p.Woche)===week&&String(p.Einheit)===unit);
  const info={Woche:week,Einheit:unit,Uebung:name,Saetze_SOLL:sets,Wdh_SOLL:reps,
    Einheitsname:own.length?own[0].Einheitsname:'Einheit '+unit};
  const result=addPlanExerciseV6_(info);
  return 'Ãbung angelegt: '+name+' (Woche '+week+', '+unit+'). ID '+result.planId;
});}

function UI_UNIT_ADD_V63(){return uiRunV63_(function(){
  const week=uiNumV63_('Neue Einheit: Trainingswoche',1);
  const unit=uiPromptV63_('Einheit','Beliebiger Name, z. B. OberkÃ¶rper').trim();
  if(!validUnitV65_(unit))throw new Error('Einheitsname muss 1â80 Zeichen lang sein.');
  const rows=readObjectsV5_(installedSpreadsheetV5_(),'Trainingsplan_Coach');
  if(rows.some(p=>Number(p.Woche)===week&&String(p.Einheit)===unit))throw new Error('Die Einheit existiert bereits. Zum Erweitern âNeue Ãbung hinzufÃ¼genâ verwenden.');
  const title=uiPromptV63_('Bezeichnung der Einheit','Beispiel: OberkÃ¶rper');
  const exercise=uiPromptV63_('Erste Ãbung','Beispiel: Rudern');
  const sets=uiNumV63_('Anzahl SÃ¤tze fÃ¼r erste Ãbung',1);
  const reps=uiPromptV63_('Wiederholungsziel fÃ¼r erste Ãbung','Beispiel: 8-12');
  if(!exercise||!reps)throw new Error('Ãbung und Wiederholungsziel erforderlich.');
  const result=addPlanExerciseV6_({Woche:week,Einheit:unit,Einheitsname:title||'Einheit '+unit,Uebung:exercise,Saetze_SOLL:sets,Wdh_SOLL:reps});
  return 'Einheit '+unit+' fÃ¼r Woche '+week+' angelegt. Weitere Ãbungen Ã¼ber das MenÃ¼ hinzufÃ¼gen. '+result.planId;
});}

function UI_WEEK_COPY_V63(){return uiRunV63_(function(){
  const source=uiNumV63_('Bestehende Quellwoche',1),target=uiNumV63_('Neue Zielwoche',1);
  return copyPlanWeekV6_(source,target,false);
});}

function UI_PLAN_DISABLE_V63(){return uiRunV63_(function(){
  const id=uiSelectedV63_('Trainingsplan_Coach','Plan_ID');
  return savePlanExerciseV6_(id,{Aktiv:false});
});}

/** M9 (V7.20.1): ergaenzt jetzt auch Planposition_ID (wie onEdit). */
function UI_PLAN_CHECK_V63(){return uiRunV63_(function(){
  const sh=requireSheetV5_(installedSpreadsheetV5_(),'Trainingsplan_Coach');
  const h=headerMapV5_(headersV5_(sh));let assigned=0;
  for(let r=2;r<=sh.getLastRow();r++){
    const data=sh.getRange(r,1,1,sh.getLastColumn()).getValues()[0];
    if(!String(data[h.Uebung]||'').trim())continue;
    if(!data[h.Plan_ID]){sh.getRange(r,h.Plan_ID+1).setValue('P-'+Utilities.getUuid());assigned++;}
    if(!data[h.Uebung_ID]){sh.getRange(r,h.Uebung_ID+1).setValue('E-'+Utilities.getUuid());assigned++;}
    if(h.Planposition_ID!==undefined&&!data[h.Planposition_ID]){sh.getRange(r,h.Planposition_ID+1).setValue('PP-'+Utilities.getUuid());assigned++;}
  }
  const check=AUDIT_RUNTIME_V6();
  return 'IDs ergÃ¤nzt: '+assigned+'; PlanprÃ¼fung: '+check.status+'; ungÃ¼ltige aktive Ãbungen: '+check.invalidActivePlans.length+'; doppelte IDs: '+check.duplicatePlanIds.length;
});}

function UI_SESSION_REOPEN_V63(){return uiRunV63_(function(){
  return reopenTrainingSessionV6_(uiSelectedV63_('Trainingssessions','Session_ID'));
});}

function UI_SESSION_MOVE_V63(){return uiRunV63_(function(){
  const id=uiSelectedV63_('Trainingssessions','Session_ID');
  const week=uiNumV63_('Neue Sessionwoche',1);
  const unit=uiPromptV63_('Neue Einheit','Beliebiger Name').trim();
  return moveSessionV6_(id,week,unit);
});}

function coachDigestV64_(salt,pass){const b=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,salt+':'+pass);return Utilities.base64EncodeWebSafe(b);}

function COACH_SET_PASSPHRASE_V64(){
  const ui=SpreadsheetApp.getUi(),r=ui.prompt('Coach-Passphrase festlegen','Mindestens 12 Zeichen. Nicht mit dem Trainierenden teilen.',ui.ButtonSet.OK_CANCEL);
  if(r.getSelectedButton()!==ui.Button.OK)return;
  const pass=String(r.getResponseText()||'');if(pass.length<12)throw new Error('Mindestens 12 Zeichen erforderlich.');
  const salt=Utilities.getUuid(),p=PropertiesService.getScriptProperties();p.setProperty('COACH_SALT_V64',salt);p.setProperty('COACH_HASH_V64',coachDigestV64_(salt,pass));ui.alert('Coach-Passphrase hinterlegt. Link: Web-App-Adresse mit ?view=coach.');
}

/** H2 (V7.20.1): Fehlversuchsbremse. Nach 5 Fehlversuchen 15 Minuten gesperrt.
 * Der Zaehler ist global, da es genau eine Coach-Passphrase gibt. */
function COACH_LOGIN_V64(pass){
  const p=PropertiesService.getScriptProperties(),salt=p.getProperty('COACH_SALT_V64'),hash=p.getProperty('COACH_HASH_V64');
  if(!salt||!hash)throw new Error('Passphrase noch nicht im Sheets-MenÃ¼ eingerichtet.');
  const cache=CacheService.getScriptCache(),failKey='coach64_fails',fails=Number(cache.get(failKey)||0);
  if(fails>=5)throw new Error('Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.');
  if(coachDigestV64_(salt,String(pass||''))!==hash){
    cache.put(failKey,String(fails+1),900);
    throw new Error('Anmeldung fehlgeschlagen.');
  }
  cache.remove(failKey);
  const token=Utilities.getUuid()+Utilities.getUuid();CacheService.getScriptCache().put('coach64_'+token,'1',3600);return {token:token};
}

function COACH_LOGOUT_V64(token){if(token)CacheService.getScriptCache().remove('coach64_'+String(token));return true;}

function coachRequireV64_(token){if(!token||!CacheService.getScriptCache().get('coach64_'+String(token)))throw new Error('Coach-Anmeldung abgelaufen. Bitte erneut anmelden.');}

function COACH_GET_PLAN_V64(token){
 coachRequireV64_(token);
 const ss=installedSpreadsheetV5_(),sh=ss.getSheetByName('Trainingsplan_Coach');
 if(!sh)throw new Error('Tabellenblatt Trainingsplan_Coach fehlt. Bitte bestehende Tabellenstruktur prÃ¼fen.');
 const heads=sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0].map(s=>String(s).trim());
 const needed=['Woche','Einheit','Plan_ID','Uebung','Position'];
 const missing=needed.filter(h=>!heads.includes(h));
 if(missing.length)throw new Error('Trainingsplan_Coach: Pflichtspalten fehlen: '+missing.join(', '));
 const num=sh.getLastRow()-1;
 if(num<1)return {rows:[],notice:'Kein Plan vorhanden. In Wochen / Einheiten eine neue Einheit anlegen.'};
 const vals=sh.getRange(2,1,num,heads.length).getDisplayValues();
 const rows=vals.filter(r=>r.some(v=>v!=='')).map(r=>{
   const o={};heads.forEach((h,i)=>o[h]=r[i]);
   o.Woche=Number(o.Woche);o.Position=Number(o.Position);o.Saetze_SOLL=Number(o.Saetze_SOLL);
   o.Aktiv=String(o.Aktiv).toLowerCase()==='true'||String(o.Aktiv).toLowerCase()==='wahr';
   return o;
 });
 return {rows:rows};
}

/** H1: erwartet die echte Sheet-Zeilennummer (ab 2), nicht den Array-Index. */
function coachWriteRowV64_(sh,rowNumber,changes){
  if(!Number.isInteger(rowNumber)||rowNumber<2)throw new Error('UngÃ¼ltige Zeilennummer.');
  const h=headersV5_(sh),map=headerMapV5_(h),range=sh.getRange(rowNumber,1,1,h.length),row=range.getValues()[0];
  Object.keys(changes).forEach(k=>{if(map[k]===undefined)throw new Error('Spalte nicht gefunden: '+k);row[map[k]]=cellV7201_(k,changes[k])});
  range.setValues([row]);
}

function coachValidateV64_(d){if(!d||!String(d.Uebung||'').trim()||!String(d.Wdh_SOLL||'').trim()||!Number.isInteger(Number(d.Saetze_SOLL))||Number(d.Saetze_SOLL)<1||Number(d.Saetze_SOLL)>20||!Number.isInteger(Number(d.Position))||Number(d.Position)<1)throw new Error('UngÃ¼ltiger Ãbungsdatensatz.');}

/** H3 (V7.20.1): Nur diese Felder duerfen ueber die Coach-API geschrieben werden. */
const COACH_EDITABLE_V64=Object.freeze(['Uebung','Muskelgruppe','Saetze_SOLL','Wdh_SOLL','Gewicht_SOLL_kg','RIR_SOLL','Position','Technik','Plan_Notiz','Aktiv']);
function pickEditableV64_(d){
  const o={};
  if(!d||typeof d!=='object')return o;
  COACH_EDITABLE_V64.forEach(function(k){
    if(d[k]===undefined)return;
    o[k]=typeof d[k]==='string'?d[k].slice(0,1000):d[k];
  });
  return o;
}

function COACH_SAVE_EXERCISE_V64(token,arg){coachRequireV64_(token);return withLockV5_(function(){
  const ss=installedSpreadsheetV5_(),sh=requireSheetV5_(ss,'Trainingsplan_Coach'),all=readObjectsV5_(ss,'Trainingsplan_Coach',true);const d=pickEditableV64_(arg&&arg.data);coachValidateV64_(d);
  const week=Number(arg.week),unit=String(arg.unit||'');if(!Number.isInteger(week)||week<1||!validUnitV65_(unit))throw new Error('UngÃ¼ltige Woche/Einheit.');
  const other=all.filter(r=>Number(r.Woche)===week&&String(r.Einheit)===unit&&String(r.Plan_ID)!==String(arg.planId||''));
  if(other.some(r=>Number(r.Position)===Number(d.Position)))throw new Error('Position ist in dieser Einheit bereits belegt.');
  if(arg.planId){const cur=all.find(r=>String(r.Plan_ID)===String(arg.planId));if(!cur)throw new Error('Ãbung nicht gefunden.');if(Number(cur.Woche)!==week||String(cur.Einheit)!==unit)throw new Error('Einheit darf nicht per Ãbungseditor gewechselt werden.');
    coachWriteRowV64_(sh,cur.__row,d);markReportsDirtyV54_();syncFormUnitChoicesSafeV712_();return {status:'SAVED',planId:arg.planId};}
  const name=other.length?String(other[0].Einheitsname||''):unit;
  const obj=Object.assign({},d,{Plan_ID:'P-'+Utilities.getUuid(),Uebung_ID:'E-'+Utilities.getUuid(),Planposition_ID:'PP-'+Utilities.getUuid(),Woche:week,Einheit:unit,Einheitsname:name});
  appendObjectsV5_(ss,'Trainingsplan_Coach',[obj]);markReportsDirtyV54_();syncFormUnitChoicesSafeV712_();return {status:'CREATED',planId:obj.Plan_ID};
});}

function COACH_COPY_WEEK_V64(token,from,to){coachRequireV64_(token);return copyPlanWeekV6_(from,to,false);}

function COACH_NEW_UNIT_V64(token,arg){coachRequireV64_(token);return withLockV5_(function(){
  const week=Number(arg.week),unit=String(arg.unit||''),name=String(arg.name||'').trim().slice(0,200),exercise=String(arg.exercise||'').trim().slice(0,200);if(!Number.isInteger(week)||week<1||!validUnitV65_(unit)||!exercise)throw new Error('Angaben ungÃ¼ltig.');
  const ss=installedSpreadsheetV5_(),all=readObjectsV5_(ss,'Trainingsplan_Coach');if(all.some(r=>Number(r.Woche)===week&&String(r.Einheit)===unit))throw new Error('Einheit existiert bereits; bitte dort Ãbungen ergÃ¤nzen.');
  appendObjectsV5_(ss,'Trainingsplan_Coach',[{Plan_ID:'P-'+Utilities.getUuid(),Uebung_ID:'E-'+Utilities.getUuid(),Planposition_ID:'PP-'+Utilities.getUuid(),Woche:week,Einheit:unit,Einheitsname:name||unit,Position:1,Uebung:exercise,Saetze_SOLL:3,Wdh_SOLL:'8-12',Aktiv:true}]);markReportsDirtyV54_();syncFormUnitChoicesSafeV712_();return {status:'CREATED'};
});}

function COACH_RENAME_UNIT_V64(token,week,unit,name){coachRequireV64_(token);return withLockV5_(function(){
  if(!String(name||'').trim())throw new Error('Name fehlt.');const ss=installedSpreadsheetV5_(),sh=requireSheetV5_(ss,'Trainingsplan_Coach'),rows=readObjectsV5_(ss,'Trainingsplan_Coach',true);let count=0;
  rows.forEach(r=>{if(Number(r.Woche)===Number(week)&&String(r.Einheit)===String(unit)){coachWriteRowV64_(sh,r.__row,{Einheitsname:String(name).trim().slice(0,200)});count++;}});if(!count)throw new Error('Einheit nicht gefunden.');markReportsDirtyV54_();return {changed:count};
});}

function COACH_DISABLE_UNIT_V64(token,week,unit){coachRequireV64_(token);return withLockV5_(function(){
  const ss=installedSpreadsheetV5_(),sh=requireSheetV5_(ss,'Trainingsplan_Coach'),rows=readObjectsV5_(ss,'Trainingsplan_Coach',true);let count=0;
  rows.forEach(r=>{if(Number(r.Woche)===Number(week)&&String(r.Einheit)===String(unit)){coachWriteRowV64_(sh,r.__row,{Aktiv:false});count++;}});if(!count)throw new Error('Einheit nicht gefunden.');markReportsDirtyV54_();syncFormUnitChoicesSafeV712_();return {disabled:count};
});}

function validUnitV65_(value){const s=String(value==null?'':value).trim();return s.length>=1&&s.length<=80&&!/[\r\n\t]/.test(s);}

function unitCodesV65_(plan,week){const seen=new Set(),result=[];plan.forEach(function(p){const u=String(p.Einheit||'').trim();if(Number(p.Woche)===Number(week)&&validUnitV65_(u)&&!seen.has(u)){seen.add(u);result.push(u);}});return result;}

/** Existing forms only. Never create replacement forms or silently reset historical answers. */
function formSpecsV7121_(){
  return [
    {prop:'V5_DAILY_FORM_ID',config:'Daily_Form_ID',title:'Trainingseinheit',label:'Tages-Check-in',handler:'handleDailySubmitV5',daily:true},
    {prop:'V5_FEEDBACK_FORM_ID',config:'Feedback_Form_ID',title:'Einheit',label:'Trainingsfeedback',handler:'handleFeedbackSubmitV5',daily:false}
  ];
}

function formIdFromInputV7121_(value){
  const raw=String(value==null?'':value).trim();
  if(!raw)return '';
  if(/\/forms\/d\/e\//.test(raw))return '';
  const m=raw.match(/\/forms\/d\/([A-Za-z0-9_-]+)\/edit(?:[?#/]|$)/);
  if(m)return m[1];
  return /^[A-Za-z0-9_-]{6,}$/.test(raw)?raw:'';
}

function resolveExistingFormV7121_(ss,spec){
  const props=PropertiesService.getScriptProperties();
  const entries=[{source:'Skripteinstellungen',raw:props.getProperty(spec.prop)},
    {source:'Konfiguration',raw:getConfigV5_(ss,spec.config)}];
  const tested=new Set(),errors=[];
  for(let i=0;i<entries.length;i++){
    const e=entries[i];
    const id=formIdFromInputV7121_(e.raw);
    if(!id){if(String(e.raw||'').trim())errors.push(e.source+': keine gÃ¼ltige Bearbeitungs-ID');continue;}
    if(tested.has(id))continue;
    tested.add(id);
    try{
      const form=FormApp.openById(id);
      const items=form.getItems();
      const question=items.find(function(x){return x.getTitle()===spec.title;});
      if(!question||question.getType()!==FormApp.ItemType.LIST){
        errors.push(e.source+': Auswahlfrage â'+spec.title+'â nicht gefunden');
        continue;
      }
      return {form:form,id:id,question:question,source:e.source,errors:errors};
    }catch(err){errors.push(e.source+': '+String(err&&err.message||err));}
  }
  return {form:null,id:'',question:null,source:'',errors:errors};
}

function SYNC_FORM_UNITS_V65(){
  const ss=installedSpreadsheetV5_(),rows=readObjectsV5_(ss,'Trainingsplan_Coach');
  const choices=[...new Set(rows.filter(function(p){return v5Bool_(p.Aktiv);})
    .map(function(p){return String(p.Einheit||'').trim();}).filter(validUnitV65_))];
  const hasUnits=choices.length>0,props=PropertiesService.getScriptProperties(),results=[];
  formSpecsV7121_().forEach(function(spec){
    const found=resolveExistingFormV7121_(ss,spec);
    if(!found.form){
      results.push({formular:spec.label,status:'NICHT_VERBUNDEN',hinweis:'Bestehenden Formular-Bearbeitungslink Ã¼ber das MenÃ¼ erneut verbinden.',details:found.errors.join(' | ')});
      return;
    }
    try{
      const values=spec.daily?['Kein Training'].concat(choices):
        (hasUnits?choices:['Bitte zuerst Trainingsplan anlegen']);
      found.question.asListItem().setChoiceValues(values).setRequired(!spec.daily&&hasUnits);
      if(props.getProperty(spec.prop)!==found.id)props.setProperty(spec.prop,found.id);
      results.push({formular:spec.label,status:'AKTUALISIERT',quelle:found.source});
    }catch(err){
      results.push({formular:spec.label,status:'FEHLER',details:String(err&&err.message||err)});
    }
  });
  const changed=results.filter(function(x){return x.status==='AKTUALISIERT';}).length;
  const result={status:changed===2?(hasUnits?'OK':'NO_ACTIVE_UNITS'):changed===0?'FORMULARE_PRUEFEN':'TEILWEISE',formsChanged:changed,units:choices.length,forms:results};
  Logger.log('Formularabgleich: '+JSON.stringify(result));
  return result;
}

function CHECK_FORM_CONNECTIONS_V7121(){
  const ss=installedSpreadsheetV5_();
  const result=formSpecsV7121_().map(function(spec){
    const found=resolveExistingFormV7121_(ss,spec);
    return {formular:spec.label,zugriff:!!found.form,quelle:found.source||'',
      status:found.form?'OK':'FEHLT_ODER_KEIN_ZUGRIFF',hinweis:found.errors.join(' | ')};
  });
  Logger.log(JSON.stringify(result));return result;
}

function connectExistingFormDialogV7121_(daily){
  const spec=formSpecsV7121_()[daily?0:1],ui=SpreadsheetApp.getUi();
  const reply=ui.prompt(spec.label+' verbinden',
    'Bitte den Bearbeitungslink aus Google Forms einfÃ¼gen (endet auf /edit). Es wird KEIN neues Formular angelegt.',ui.ButtonSet.OK_CANCEL);
  if(reply.getSelectedButton()!==ui.Button.OK)return {status:'ABGEBROCHEN'};
  const raw=String(reply.getResponseText()||'').trim();
  if(!/^https:\/\/docs\.google\.com\/forms\/d\/[A-Za-z0-9_-]+\/edit(?:[?#/]|$)/.test(raw)){
    ui.alert('UngÃ¼ltiger Link. Ãffne das bestehende Formular im Bearbeitungsmodus und kopiere die Adresse mit /edit.');
    return {status:'LINK_UNGUELTIG'};
  }
  const id=formIdFromInputV7121_(raw);
  let form,items;
  try{form=FormApp.openById(id);items=form.getItems();}
  catch(err){throw new Error('Das bestehende Formular ist mit diesem Google-Konto nicht bearbeitbar oder wurde gelÃ¶scht. Bitte Bearbeitungsrechte und Link prÃ¼fen. Details: '+String(err&&err.message||err));}
  const item=items.find(function(x){return x.getTitle()===spec.title;});
  if(!item||item.getType()!==FormApp.ItemType.LIST)throw new Error('Das Formular hat keine Listenfrage â'+spec.title+'â. Keine Einstellung geÃ¤ndert.');
  const existing=ScriptApp.getProjectTriggers().filter(function(t){return t.getHandlerFunction()===spec.handler;});
  const alreadyConnected=existing.some(function(t){return typeof t.getTriggerSourceId==='function'&&t.getTriggerSourceId()===id;});
  if(!alreadyConnected)ScriptApp.newTrigger(spec.handler).forForm(form).onFormSubmit().create();
  const ss=installedSpreadsheetV5_();
  PropertiesService.getScriptProperties().setProperty(spec.prop,id);
  setConfigV5_(ss,spec.config,id);
  existing.forEach(function(t){
    const other=typeof t.getTriggerSourceId==='function'&&t.getTriggerSourceId()===id;
    if(!other)ScriptApp.deleteTrigger(t);
  });
  const sync=SYNC_FORM_UNITS_V65();
  ui.alert(spec.label+' verbunden. Formularauswahl: '+sync.status+'. Bestehende Antworten wurden nicht verÃ¤ndert.');
  return {status:'VERBUNDEN',formular:spec.label,abgleich:sync.status};
}
function CONNECT_DAILY_FORM_V7121(){return connectExistingFormDialogV7121_(true);}
function CONNECT_FEEDBACK_FORM_V7121(){return connectExistingFormDialogV7121_(false);}

function COACH_GET_NUTRITION_GOALS_V68(token) {
  coachRequireV64_(token);
  return readObjectsV5_(installedSpreadsheetV5_(),'Zielvorgaben').map(function(r){
    return {week:Number(r.Woche),calories:v5Number_(r.Kalorien_SOLL),protein:v5Number_(r.Protein_SOLL_g),carbs:v5Number_(r.Kohlenhydrate_SOLL_g),fat:v5Number_(r.Fett_SOLL_g)};
  }).filter(function(r){return Number.isInteger(r.week)&&r.week>0;}).sort(function(a,b){return a.week-b.week;});
}

function COACH_SAVE_NUTRITION_GOALS_V68(token,payload) {
  coachRequireV64_(token);
  return withLockV5_(function(){
    if(!payload)throw new Error('Zieldaten fehlen.');
    const week=Number(payload.week);
    if(!Number.isSafeInteger(week)||week<1||week>10000)throw new Error('UngÃ¼ltige Woche.');
    const defs=[['calories','Kalorien_SOLL',1000,10000],['protein','Protein_SOLL_g',0,1000],['carbs','Kohlenhydrate_SOLL_g',0,1500],['fat','Fett_SOLL_g',0,500]];
    const vals={};
    defs.forEach(function(d){
      const raw=payload[d[0]];
      if(raw===null||raw===undefined||String(raw).trim()==='')throw new Error('Alle vier ErnÃ¤hrungsziele mÃ¼ssen angegeben werden: '+d[0]);
      const n=Number(String(raw).replace(',','.'));
      if(!Number.isFinite(n)||n<d[2]||n>d[3])throw new Error('UngÃ¼ltiger Wert: '+d[0]);
      vals[d[1]]=n;
    });
    const sh=requireSheetV5_(installedSpreadsheetV5_(),'Zielvorgaben'),h=headersV5_(sh),map=headerMapV5_(h);
    ['Woche','Kalorien_SOLL','Protein_SOLL_g','Kohlenhydrate_SOLL_g','Fett_SOLL_g'].forEach(function(k){if(map[k]===undefined)throw new Error('Spalte fehlt: '+k);});
    const n=sh.getLastRow(),rows=n>1?sh.getRange(2,1,n-1,h.length).getValues():[];
    const matches=rows.map(function(r,i){return Number(r[map.Woche])===week?i:-1;}).filter(function(i){return i>=0;});
    if(matches.length>1)throw new Error('Woche '+week+' kommt in Zielvorgaben mehrfach vor. Bitte zuerst bereinigen.');
    const index=matches.length?matches[0]:null,row=index===null?Array(h.length).fill(''):rows[index].slice();
    row[map.Woche]=week;Object.keys(vals).forEach(function(k){row[map[k]]=vals[k];});
    if(index===null)sh.appendRow(row);else sh.getRange(index+2,1,1,h.length).setValues([row]);
    markReportsDirtyV54_();
    return {week:week,calories:vals.Kalorien_SOLL,protein:vals.Protein_SOLL_g,carbs:vals.Kohlenhydrate_SOLL_g,fat:vals.Fett_SOLL_g};
  });
}

function syncFormUnitChoicesSafeV712_(){
  try{return SYNC_FORM_UNITS_V65();}
  catch(e){Logger.log('Formular-Einheiten konnten nicht synchronisiert werden: '+String(e&&e.message||e));return {status:'ERROR',message:String(e&&e.message||e)};}
}

function HANDLE_PLAN_FORM_EDIT_V712(e){
  if(!e||!e.range||e.range.getSheet().getName()!=='Trainingsplan_Coach'||e.range.getRow()===1)return;
  const sh=e.range.getSheet(),cols=headerMapV5_(headersV5_(sh));
  const first=e.range.getColumn(),last=e.range.getLastColumn();
  if([cols.Einheit,cols.Aktiv].every(index=>index===undefined||index+1<first||index+1>last))return;
  return syncFormUnitChoicesSafeV712_();
}

/** Menueeintrag: aktiviert die ereignisgesteuerte Aktualisierung (nur Tabellenmenue). */
function ENABLE_FORM_SYNC_V712(){return ENABLE_EVENT_UPDATES_V713();}


// =================== Videos.gs ===================

function idColumnsV76_(sheet,names){
  const h=headersV5_(sheet);
  names.forEach(function(name){if(h.indexOf(name)<0)sheet.getRange(1,sheet.getLastColumn()+1).setValue(name);});
}

function videoHeadersV76_(){return ['Video_ID','Datum','Session_ID','Woche','Einheit','Plan_ID','Planposition_ID','Uebung_ID','Uebung','Drive_File_ID','Dateiname','Groesse_Bytes'];}

function ensureVideoSheetV76_(ss){
  let sh=ss.getSheetByName('Uebungsvideos');
  if(!sh){sh=ss.insertSheet('Uebungsvideos');const h=videoHeadersV76_();sh.getRange(1,1,1,h.length).setValues([h]);sh.setFrozenRows(1);styleHeaderV5_(sh.getRange(1,1,1,h.length));}
  idColumnsV76_(sh,videoHeadersV76_());return sh;
}

var VIDEO_FOLDER_PROPERTY_V710 = 'TRAINING_VIDEO_FOLDER_V76';

var VIDEO_FOLDER_SELECTED_V710 = 'TRAINING_VIDEO_FOLDER_SELECTED_BY_ATHLETE_V710';

var VIDEO_FOLDER_RESOURCEKEY_V710 = 'TRAINING_VIDEO_FOLDER_RESOURCEKEY_V710';

function parseVideoFolderInputV710_(input) {
  var value = String(input || '').trim(), id = '', key = '';
  if (/^[A-Za-z0-9_-]{15,}$/.test(value)) id = value;
  else if (/^https:\/\/drive\.google\.com\//i.test(value)) {
    var match = /\/folders\/([A-Za-z0-9_-]{15,})(?:[?\/#]|$)/i.exec(value);
    if (!match) match = /[?&]id=([A-Za-z0-9_-]{15,})(?:[&#]|$)/i.exec(value);
    if (match) id = match[1];
    var resourceKey = /[?&]resourcekey=([A-Za-z0-9_-]+)/i.exec(value);
    if (resourceKey) key = resourceKey[1];
  }
  if (!id) throw new Error('Bitte einen gÃ¼ltigen Google-Drive-Ordnerlink oder eine Ordner-ID eingeben.');
  return {id:id, resourceKey:key};
}

function getVideoFolderV710_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(VIDEO_FOLDER_PROPERTY_V710);
  if (props.getProperty(VIDEO_FOLDER_SELECTED_V710) !== '1' || !id)
    return {configured:false,name:'Noch kein Ordner gewÃ¤hlt',url:''};
  var key=props.getProperty(VIDEO_FOLDER_RESOURCEKEY_V710);
  var info={configured:true,name:'Ordner',url:'https://drive.google.com/drive/folders/'+encodeURIComponent(id)};
  try {
    var folder=key ? DriveApp.getFolderByIdAndResourceKey(id,key) : DriveApp.getFolderById(id);
    info.name=folder.getName();info.url=folder.getUrl();
  } catch(e) {
    info.warning='Der gewÃ¤hlte Ordner ist nicht mehr erreichbar. Bitte erneut auswÃ¤hlen oder die Freigabe prÃ¼fen.';
  }
  return info;
}

function GET_VIDEO_FOLDER_V710() {
  return getVideoFolderV710_();
}

function setVideoFolderV710_(input) {
  var parsed=parseVideoFolderInputV710_(input),folder;
  try {
    folder=parsed.resourceKey
      ? DriveApp.getFolderByIdAndResourceKey(parsed.id,parsed.resourceKey)
      : DriveApp.getFolderById(parsed.id);
    folder.getName();
  } catch(e) {
    throw new Error('Ordner nicht erreichbar. Bitte den Link prÃ¼fen. Der Trainer muss den Ordner fÃ¼r das Konto mit Schreibzugriff freigeben, unter dem die Web-App lÃ¤uft.');
  }
  var probe;
  try {
    probe=folder.createFile('.__trainingstagebuch_test_'+Utilities.getUuid()+'.txt','Temporary permission test');
  } catch(e) {
    throw new Error('Keine Schreibberechtigung fÃ¼r diesen Ordner. Der Trainer muss fÃ¼r das ausfÃ¼hrende Web-App-Konto die Rolle Bearbeiter vergeben.');
  }
  try { probe.setTrashed(true); }
  catch(e) { throw new Error('Testdatei konnte nicht entfernt werden. Speicherort unverÃ¤ndert.'); }
  var props=PropertiesService.getScriptProperties();
  var settings={};settings[VIDEO_FOLDER_PROPERTY_V710]=parsed.id;
  settings[VIDEO_FOLDER_SELECTED_V710]='1';
  settings[VIDEO_FOLDER_RESOURCEKEY_V710]=parsed.resourceKey||'';
  props.setProperties(settings,false);
  return {configured:true,name:folder.getName(),url:folder.getUrl(),message:'Gespeichert. Alle kÃ¼nftigen Aufnahmen werden in diesem Ordner abgelegt. Bisherige Videos bleiben unverÃ¤ndert.'};
}

function SET_VIDEO_FOLDER_V710(folderLink) {
  return withLockV5_(function(){return setVideoFolderV710_(folderLink);});
}

var VIDEO_MAX_BYTES_V78 = 40 * 1024 * 1024;

var VIDEO_CHUNK_BYTES_V78 = 2 * 1024 * 1024;

var VIDEO_UPLOAD_KEY_V78 = 'VIDEO_UPLOAD_';

function videoMimeV78_(mime, name) {
  var types = {'video/mp4':'.mp4','video/quicktime':'.mov','video/webm':'.webm',
    'video/3gpp':'.3gp','video/x-m4v':'.m4v'};
  var endings = {mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',
    m4v:'video/x-m4v','3gp':'video/3gpp'};
  var supplied = String(mime || '').toLowerCase().split(';')[0].trim();
  var extension = String(name || '').toLowerCase().split('.').pop();
  var accepted = types[supplied] ? supplied : endings[extension];
  if (!accepted || !types[accepted]) throw new Error('Nur MP4, MOV, WebM, M4V und 3GP werden unterstÃ¼tzt.');
  return {mime:accepted,ext:types[accepted]};
}

function uploadHeaderV78_(response, key) {
  var headers = response.getAllHeaders();
  var wanted = key.toLowerCase();
  var names = Object.keys(headers);
  for (var i=0;i<names.length;i++) if (names[i].toLowerCase()===wanted) return String(headers[names[i]]);
  return '';
}

function uploadInfoV78_(uploadId) {
  if (!/^[a-f0-9-]{36}$/i.test(String(uploadId || ''))) throw new Error('UngÃ¼ltige Uploadkennung.');
  var props=PropertiesService.getScriptProperties();
  var raw=props.getProperty(VIDEO_UPLOAD_KEY_V78+uploadId);
  if (!raw) throw new Error('Upload nicht gefunden. Bitte Video erneut auswÃ¤hlen.');
  var info=JSON.parse(raw);
  if (!/^https:\/\/www\.googleapis\.com\//.test(info.url)) throw new Error('UngÃ¼ltige Drive-Upload-Adresse.');
  return {info:info,props:props,key:VIDEO_UPLOAD_KEY_V78+uploadId};
}

/** M11 (V7.20.1): Abgebrochene Uploads (aelter als 24 Stunden) aus den Script Properties entfernen. */
function cleanupStaleUploadsV7201_(props) {
  var all=props.getProperties(),limit=Date.now()-24*3600*1000;
  Object.keys(all).forEach(function(k){
    if(k.indexOf(VIDEO_UPLOAD_KEY_V78)!==0)return;
    try{var i=JSON.parse(all[k]);if(!(Number(i.created)>=limit))props.deleteProperty(k);}
    catch(e){props.deleteProperty(k);}
  });
}

function BEGIN_VIDEO_UPLOAD_V78(meta) {
  if (!meta || !meta.sessionId || !meta.planId) throw new Error('Session und Ãbung sind erforderlich.');
  var size=Number(meta.size);
  if (!Number.isSafeInteger(size) || size<100 || size>VIDEO_MAX_BYTES_V78)
    throw new Error('Das Video muss zwischen 100 Byte und 40 MB groÃ sein.');
  var format=videoMimeV78_(meta.mime,meta.filename);
  var ss=installedSpreadsheetV5_();
  var session=getSessionV51_(ss,meta.sessionId);
  var plan=readObjectsV5_(ss,'Trainingsplan_Coach').find(function(p){
    return String(p.Plan_ID)===String(meta.planId) && Number(p.Woche)===Number(session.Woche)
      && String(p.Einheit)===String(session.Einheit);
  });
  if (!plan || !String(plan.Planposition_ID || ''))
    throw new Error('Ãbung nicht eindeutig zugeordnet. V7.6-ID-Upgrade zuerst ausfÃ¼hren.');
  var props=PropertiesService.getScriptProperties();
  cleanupStaleUploadsV7201_(props);
  if (props.getProperty(VIDEO_FOLDER_SELECTED_V710)!=='1')
    throw new Error('Video-Speicherort noch nicht gewÃ¤hlt. Bitte in der Trainings-App unter Video-Speicherort den freigegebenen Ordner festlegen.');
  var folderId=props.getProperty(VIDEO_FOLDER_PROPERTY_V710);
  if (!folderId) throw new Error('Kein Videoordner hinterlegt. Bitte den Speicherort in der Trainings-App festlegen.');
  var folderKey=props.getProperty(VIDEO_FOLDER_RESOURCEKEY_V710);
  (folderKey ? DriveApp.getFolderByIdAndResourceKey(folderId,folderKey) : DriveApp.getFolderById(folderId)).getId();
  var uploadId=Utilities.getUuid();
  var filename='W'+session.Woche+'_'+String(session.Einheit).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,24)
    +'_'+String(plan.Uebung).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,32)
    +'_'+uploadId.slice(0,8)+format.ext;
  var url='https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id%2Cname%2Csize';
  var response=UrlFetchApp.fetch(url,{
    method:'post',contentType:'application/json; charset=UTF-8',
    headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken(),
      'X-Upload-Content-Type':format.mime,'X-Upload-Content-Length':String(size)},
    payload:JSON.stringify({name:filename,mimeType:format.mime,parents:[folderId]}),
    muteHttpExceptions:true,followRedirects:false
  });
  if (response.getResponseCode()!==200) throw new Error('Drive hat den Upload nicht gestartet (HTTP '+response.getResponseCode()+').');
  var location=uploadHeaderV78_(response,'Location');
  if (!/^https:\/\/www\.googleapis\.com\//.test(location))
    throw new Error('Drive hat keine gÃ¼ltige Upload-Sitzung zurÃ¼ckgegeben.');
  var info={url:location,total:size,offset:0,mime:format.mime,filename:filename,
    sessionId:String(session.Session_ID),planId:String(plan.Plan_ID),
    positionId:String(plan.Planposition_ID),week:Number(session.Woche),unit:String(session.Einheit),
    exerciseId:String(plan.Uebung_ID),exercise:String(plan.Uebung),created:Date.now()};
  props.setProperty(VIDEO_UPLOAD_KEY_V78+uploadId,JSON.stringify(info));
  return {uploadId:uploadId,offset:0,chunkSize:VIDEO_CHUNK_BYTES_V78,total:size};
}

function videoRecordV78_(uploadId, bundle) {
  var info=bundle.info,props=bundle.props;
  if (!info.fileId) throw new Error('Drive-Datei noch nicht abgeschlossen.');
  var ss=installedSpreadsheetV5_();
  ensureVideoSheetV76_(ss);
  var existing=readObjectsV5_(ss,'Uebungsvideos').some(function(x){
    return String(x.Drive_File_ID)===String(info.fileId);
  });
  if (!existing) appendObjectsV5_(ss,'Uebungsvideos',[{
    Video_ID:uploadId,Datum:new Date(),Session_ID:info.sessionId,Woche:info.week,Einheit:info.unit,
    Plan_ID:info.planId,Planposition_ID:info.positionId,Uebung_ID:info.exerciseId,
    Uebung:info.exercise,Drive_File_ID:info.fileId,Dateiname:info.filename,Groesse_Bytes:info.total
  }]);
  props.deleteProperty(bundle.key);
  return {ok:true,complete:true,offset:info.total,total:info.total,
    url:'https://drive.google.com/file/d/'+encodeURIComponent(info.fileId)+'/view'};
}

function videoResponseV78_(uploadId,bundle,response) {
  var info=bundle.info,code=response.getResponseCode();
  if (code===200 || code===201) {
    var file;
    try {file=JSON.parse(response.getContentText());}catch(e){throw new Error('Drive lieferte keine lesbare Datei-ID.');}
    if (!file.id) throw new Error('Drive lieferte keine Datei-ID.');
    info.fileId=String(file.id);info.offset=info.total;
    bundle.props.setProperty(bundle.key,JSON.stringify(info));
    return videoRecordV78_(uploadId,bundle);
  }
  if (code===308) {
    var range=uploadHeaderV78_(response,'Range');
    var match=/bytes=0-(\d+)/.exec(range);
    var next=match?Number(match[1])+1:0;
    if (!Number.isSafeInteger(next) || next<0 || next>info.total)
      throw new Error('Drive meldet eine ungÃ¼ltige Uploadposition.');
    info.offset=next;
    bundle.props.setProperty(bundle.key,JSON.stringify(info));
    return {ok:true,complete:false,offset:next,total:info.total};
  }
  if (code===404 || code===410) {
    bundle.props.deleteProperty(bundle.key);
    throw new Error('Die Drive-Upload-Sitzung ist abgelaufen. Bitte Upload erneut starten.');
  }
  Logger.log('Drive-Upload unterbrochen HTTP '+code+': '+response.getContentText().slice(0,200));
  throw new Error('Drive-Upload unterbrochen (HTTP '+code+').');
}

function SEND_VIDEO_CHUNK_V78(uploadId,offset,base64) {
  var bundle=uploadInfoV78_(uploadId),info=bundle.info;
  if (info.fileId) return videoRecordV78_(uploadId,bundle);
  offset=Number(offset);
  if (!Number.isSafeInteger(offset) || offset!==info.offset)
    throw new Error('Uploadposition stimmt nicht Ã¼berein. Uploadstatus neu abfragen.');
  var encoded=String(base64||'');
  if (encoded.length<4 || encoded.length>Math.ceil(VIDEO_CHUNK_BYTES_V78/3)*4+4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw new Error('Videoblock beschÃ¤digt oder zu groÃ.');
  var bytes=Utilities.base64Decode(encoded);
  if (!bytes.length || bytes.length>VIDEO_CHUNK_BYTES_V78 || offset+bytes.length>info.total)
    throw new Error('UngÃ¼ltige VideoblockgrÃ¶Ãe.');
  if (offset+bytes.length<info.total && bytes.length%(256*1024)!==0)
    throw new Error('ZwischenblÃ¶cke mÃ¼ssen ein Vielfaches von 256 KB enthalten.');
  var response=UrlFetchApp.fetch(info.url,{
    method:'put',contentType:info.mime,
    headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken(),
      'Content-Range':'bytes '+offset+'-'+(offset+bytes.length-1)+'/'+info.total},
    payload:Utilities.newBlob(bytes,info.mime),muteHttpExceptions:true,followRedirects:false
  });
  return videoResponseV78_(uploadId,bundle,response);
}

function VIDEO_UPLOAD_STATUS_V78(uploadId) {
  var bundle=uploadInfoV78_(uploadId),info=bundle.info;
  if (info.fileId) return videoRecordV78_(uploadId,bundle);
  var response=UrlFetchApp.fetch(info.url,{
    method:'put',contentType:info.mime,
    headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken(),
      'Content-Range':'bytes */'+info.total},
    payload:'',muteHttpExceptions:true,followRedirects:false
  });
  return videoResponseV78_(uploadId,bundle,response);
}

function listVideosV76_(ss,plan,sessionId,all){
  const sh=ss.getSheetByName('Uebungsvideos');if(!sh)return [];
  const key=String(plan.Planposition_ID||'');
  return readObjectsV5_(ss,'Uebungsvideos').filter(v=>key&&String(v.Planposition_ID)===key&&(!sessionId||all||String(v.Session_ID)===String(sessionId)))
    .sort((a,b)=>new Date(b.Datum)-new Date(a.Datum)).slice(0,50).map(v=>({week:Number(v.Woche),unit:String(v.Einheit),exercise:String(v.Uebung),date:v.Datum instanceof Date?Utilities.formatDate(v.Datum,V5.TZ,'dd.MM.yyyy HH:mm'):String(v.Datum),name:String(v.Dateiname),url:'https://drive.google.com/file/d/'+encodeURIComponent(String(v.Drive_File_ID))+'/view',preview:'https://drive.google.com/file/d/'+encodeURIComponent(String(v.Drive_File_ID))+'/preview'}));
}

function GET_EXERCISE_VIDEOS_V76(sessionId,planId){
 const ss=installedSpreadsheetV5_(),session=getSessionV51_(ss,sessionId);
 const plan=readObjectsV5_(ss,'Trainingsplan_Coach').find(p=>String(p.Plan_ID)===String(planId)&&Number(p.Woche)===Number(session.Woche)&&String(p.Einheit)===String(session.Einheit));
 if(!plan)throw new Error('Ãbung gehÃ¶rt nicht zur Session.');
 return listVideosV76_(ss,plan,sessionId,false);
}

function COACH_LIST_VIDEOS_V76(token,planId){
 coachRequireV64_(token);const ss=installedSpreadsheetV5_(),plan=readObjectsV5_(ss,'Trainingsplan_Coach').find(p=>String(p.Plan_ID)===String(planId));
 if(!plan)throw new Error('Ãbung nicht gefunden.');return listVideosV76_(ss,plan,null,true);
}

function COACH_LIST_SESSION_VIDEOS_V76(token,week,unit){
 coachRequireV64_(token);
 const ss=installedSpreadsheetV5_();if(!ss.getSheetByName('Uebungsvideos'))return [];
 return readObjectsV5_(ss,'Uebungsvideos').filter(v=>Number(v.Woche)===Number(week)&&String(v.Einheit)===String(unit))
  .sort((a,b)=>new Date(b.Datum)-new Date(a.Datum)).slice(0,70)
  .map(v=>({week:Number(v.Woche),unit:String(v.Einheit),exercise:String(v.Uebung),date:v.Datum instanceof Date?Utilities.formatDate(v.Datum,V5.TZ,'dd.MM.yyyy HH:mm'):String(v.Datum),url:'https://drive.google.com/file/d/'+encodeURIComponent(String(v.Drive_File_ID))+'/view',preview:'https://drive.google.com/file/d/'+encodeURIComponent(String(v.Drive_File_ID))+'/preview'}));
}

function CHECK_VIDEO_UPLOAD_V78() {
  var props=PropertiesService.getScriptProperties();
  if (props.getProperty(VIDEO_FOLDER_SELECTED_V710)!=='1') throw new Error('Bitte zuerst den Video-Speicherort in der Trainings-App auswÃ¤hlen.');
  var folderId=props.getProperty(VIDEO_FOLDER_PROPERTY_V710);
  if (!folderId) throw new Error('Videoordner fehlt. Bitte Speicherort in der Trainings-App auswÃ¤hlen.');
  var key=props.getProperty(VIDEO_FOLDER_RESOURCEKEY_V710);
  var folderName=(key ? DriveApp.getFolderByIdAndResourceKey(folderId,key) : DriveApp.getFolderById(folderId)).getName();
  var response=UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=user',{
    method:'get',headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},
    muteHttpExceptions:true
  });
  var result={videoFolderReady:!!folderName,driveHttpStatus:response.getResponseCode(),
    maxVideoMB:40,chunkMB:2};
  Logger.log(JSON.stringify(result));
  if (result.driveHttpStatus!==200)throw new Error('Google Drive API ist nicht erreichbar: HTTP '+result.driveHttpStatus);
  return result;
}


// =================== Sync.gs ===================

function SYNC_ORIGINAL_SETUP_V77(){
  const ui=SpreadsheetApp.getUi();
  const r=ui.prompt('Trainerdatei verbinden','Link zur KOPIE der ursprÃ¼nglichen, als Google Sheets gespeicherten Trainerdatei einfÃ¼gen. Originaldatei und Trainings-App mÃ¼ssen unterschiedliche Dateien sein.',ui.ButtonSet.OK_CANCEL);
  if(r.getSelectedButton()!==ui.Button.OK)return;
  try {const x=syncOriginalConnectV77_(r.getResponseText());ui.alert('Verbunden: '+x.name+'\n'+x.message+'\nDer Abgleich lÃ¤uft nach neuen oder geÃ¤nderten EintrÃ¤gen.');}
  catch(e){ui.alert('Einrichtung fehlgeschlagen: '+e.message);throw e;}
}

function originalSyncExtractIdV77_(value){
  const s=String(value||'').trim();const m=s.match(/\/spreadsheets\/d\/([\w-]+)/);const id=m?m[1]:s;
  if(!/^[\w-]{20,}$/.test(id))throw new Error('UngÃ¼ltiger Google-Sheets-Link.');return id;
}

function originalSyncOriginalSheetV79_(target){
  const sh=target.getSheets().find(s=>/^Trainingsplan Template/i.test(s.getName())&&!/\bWoche\s+\d+\s*-\s*\d+/i.test(s.getName()));
  if(!sh)throw new Error('Das originale Blatt âTrainingsplan Template ...â fehlt.');return sh;
}

/** M1 (V7.20.1): Zeilenpruefung aus der zentralen Layoutkonstante. */
function originalSyncValidateTargetV77_(target){
  const source=originalSyncOriginalSheetV79_(target);
  if(!target.getSheetByName('Datentracker')||!target.getSheetByName('Overview'))throw new Error('Trainerdatei nicht erkannt: Datentracker/Overview fehlen.');
  if(source.getMaxColumns()<11+9*67+50||source.getMaxRows()<ORIGINAL_SYNC_V77.LAST_ROW)throw new Error('Zehn-Wochen-Layout passt nicht zur Originaldatei.');
}

/** M6 (V7.20.1): Sync-Zustand gehoert zu genau einer Trainerdatei. Beim Trennen oder
 * Verbinden einer neuen Datei werden alle Baselines, Hashes und Konflikte entfernt. */
function syncPurgeStateV7201_(){
  const p=PropertiesService.getScriptProperties(),keys=p.getKeys();
  const prefixes=['SYNC_V715_','SYNC_V79_BLOCK_',TRAINER_ACTUAL_V719.baseline];
  const exact=['SYNC_V711_DAILY_HASH','SYNC_ORIGINAL_V79_LAST','SYNC_V79_ACTIVATED',
    TRAINER_BACKSYNC_V714.dirtyWeeks,TRAINER_BACKSYNC_V714.lastResult,
    TRAINER_ACTUAL_V719.dirty,TRAINER_ACTUAL_V719.conflicts,TRAINER_ACTUAL_V719.last];
  let removed=0;
  keys.forEach(function(k){
    if(exact.indexOf(k)>=0||prefixes.some(function(pre){return k.indexOf(pre)===0;})){p.deleteProperty(k);removed++;}
  });
  return removed;
}

function syncOriginalConnectV77_(input){
  const id=originalSyncExtractIdV77_(input),source=installedSpreadsheetV5_();
  if(source.getId()===id)throw new Error('Die Trainerdatei muss von der Trainings-App getrennt sein.');
  const target=SpreadsheetApp.openById(id);originalSyncValidateTargetV77_(target);
  const props=PropertiesService.getScriptProperties();const old=props.getProperty(ORIGINAL_SYNC_V77.PROP);
  if(old&&old!==id)throw new Error('Bereits andere Trainerdatei verbunden. Erst bestehende Verbindung stoppen.');
  if(!old)syncPurgeStateV7201_();
  props.setProperty(ORIGINAL_SYNC_V77.PROP,id);
  try{
    const result=syncOriginalRunV7201_(false);
    if(result.ok===false)throw new Error('Erstabgleich unvollstÃ¤ndig: '+result.message+' Bitte manuell prÃ¼fen.');
    props.setProperty(TRAINER_BACKSYNC_V714.enabled,'true');
    const backsync=trainerBacksyncEnsureTriggerV714_();
    return {name:target.getName(),message:result.message,trainerBacksync:backsync};
  }
  catch(e){
    // M5: Bei bereits bestehender Verbindung bleiben Verbindung und Trigger erhalten.
    if(!old){props.deleteProperty(ORIGINAL_SYNC_V77.PROP);trainerBacksyncRemoveTriggersV714_();}
    throw e;
  }
}

function syncOriginalRunV7201_(force){
  const p=PropertiesService.getScriptProperties(),marker=p.getProperty('V713_SYNC_DIRTY');
  const result=originalSyncExecuteV77_(false,!!force);
  if(marker&&p.getProperty('V713_SYNC_DIRTY')===marker)p.deleteProperty('V713_SYNC_DIRTY');
  return result;
}

function SYNC_ORIGINAL_NOW_V77(){requireMenuContextV7201_();return syncOriginalRunV7201_(false);}

function SYNC_ORIGINAL_FORCE_V79(){requireMenuContextV7201_();return syncOriginalRunV7201_(true);}

/** Retired hook: old hourly triggers must not perform a second sync before cleanup. */
function SYNC_ORIGINAL_SCHEDULED_V77(){return {skipped:true,reason:'RETIRED_V718'};}

function syncOriginalStopV77_(){
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===ORIGINAL_SYNC_V77.HANDLER).forEach(t=>ScriptApp.deleteTrigger(t));
  trainerBacksyncRemoveTriggersV714_();
  const p=PropertiesService.getScriptProperties();
  p.deleteProperty(ORIGINAL_SYNC_V77.PROP);
  p.deleteProperty(TRAINER_BACKSYNC_V714.enabled);
  syncPurgeStateV7201_();
  return 'Sync gestoppt. Keine Zieldaten gelÃ¶scht.';
}

function SYNC_ORIGINAL_STOP_UI_V7201(){
  const ui=SpreadsheetApp.getUi();
  const a=ui.alert('Trainerdatei trennen','Verbindung, Trigger und alle Abgleich-Referenzen entfernen? Daten in beiden Dateien bleiben unverÃ¤ndert.',ui.ButtonSet.OK_CANCEL);
  if(a!==ui.Button.OK)return 'Abgebrochen.';
  const msg=syncOriginalStopV77_();ui.alert(msg);return msg;
}

function SYNC_ORIGINAL_STATUS_V77(){
  requireMenuContextV7201_();
  const p=PropertiesService.getScriptProperties(),id=p.getProperty(ORIGINAL_SYNC_V77.PROP),last=p.getProperty('SYNC_ORIGINAL_V79_LAST');
  const result={connected:!!id,targetId:id||'',eventMode:p.getProperty('V713_EVENT_ENABLED')==='true',hourlyTriggers:ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===ORIGINAL_SYNC_V77.HANDLER).length,lastResult:last?JSON.parse(last):null,
    trainerBacksync:{enabled:p.getProperty(TRAINER_BACKSYNC_V714.enabled)==='true',editTriggers:trainerBacksyncTriggersV714_().length,pendingWeeks:trainerBacksyncReadDirtyWeeksV714_(),lastResult:p.getProperty(TRAINER_BACKSYNC_V714.lastResult)||''}};
  Logger.log(JSON.stringify(result));return result;
}

function originalSyncIndexV79_(sh){
  const n=sh.getLastRow(),w=sh.getLastColumn();if(n<2||!w)return [];
  const rows=sh.getRange(1,1,n,w).getValues();const h=rows[0].map(String);
  return rows.slice(1).map(r=>Object.fromEntries(h.map((key,i)=>[key,r[i]]))).filter(x=>Object.values(x).some(v=>v!==''&&v!=null));
}

function originalSyncNumV79_(value){
  if(value==null||value==='')return null;
  const v=typeof value==='string'?value.trim().replace(',','.'):value;
  if(v instanceof Date||typeof v==='boolean')return null;
  const n=Number(v);return Number.isFinite(n)?n:null;
}

function originalSyncActiveV79_(v){return v5Bool_(v);}

function originalSyncUnitSlotsV79_(plan,first,last){
  const active=plan.filter(p=>Number(p.Woche)>=first&&Number(p.Woche)<=last&&originalSyncActiveV79_(p.Aktiv));
  const units=[...new Set(active.map(p=>String(p.Einheit||'').trim()).filter(Boolean))];
  const slots=Array(7).fill('');
  for(let i=0;i<7;i++)if(units.includes('ABCDEFG'[i]))slots[i]='ABCDEFG'[i];
  units.filter(x=>!/[A-G]/.test(x)||x.length!==1).forEach(name=>{
    const free=slots.indexOf('');if(free<0)throw new Error('Maximal 7 verschiedene Einheiten pro 10-Wochen-Tab, inklusive Freitext.');
    slots[free]=name;
  });
  for(let i=0;i<7;i++)if(!slots[i])slots[i]='ABCDEFG'[i];
  return slots;
}

function originalSyncPlanRowV79_(entry,slots){
  const index=slots.indexOf(String(entry.Einheit||'')),position=originalSyncNumV79_(entry.Position);
  if(index<0||!Number.isInteger(position)||position<1||position>13)return null;
  return ORIGINAL_SYNC_V77.STARTS[index]+2*(position-1);
}

function originalSyncTenWeekNameV79_(first){return 'Trainingsplan Woche '+first+'-'+(first+9);}

function originalSyncTitleAnchorsV715_(){return [27,90,158,225,293,359,426,493,560,627];}

function originalSyncEnsureTitlesV715_(sheet,first){
  const anchors=originalSyncTitleAnchorsV715_();
  anchors.forEach(function(col,i){
    const range=sheet.getRange(3,col),title='Dein Trainingsplan\nWOCHE '+(first+i);
    if(String(range.getDisplayValue()||'')!==title)range.setValue(title);
  });
}

function originalSyncInputCellsV715_(fn){
  for(let k=0;k<10;k++){
    const off=k*ORIGINAL_SYNC_V77.WEEK_STRIDE;
    for(const start of ORIGINAL_SYNC_V77.STARTS){
      for(let pos=0;pos<13;pos++){
        const row=start+pos*2;
        for(const [col,width] of [[11,4],[15,8],[23,2],[26,4],[30,1],[32,5],[37,3]])
          for(let dc=0;dc<width;dc++)fn(row,col+dc+off,k);
        for(const rr of [row,row+1]){
          for(const col of [40,41])fn(rr,col+off,k);
          for(let col=43;col<=52;col++)fn(rr,col+off,k);
        }
      }
    }
  }
}

/** Only remove copied HARD-CODED observations; original formulas survive 1:1. */
function originalSyncCleanTemplateConstantsV715_(sheet){
  const input=new Set();originalSyncInputCellsV715_(function(row,col){input.add(row+':'+col);});
  const ranges=[];const rowMin=ORIGINAL_SYNC_V77.STARTS[0],rowCount=ORIGINAL_SYNC_V77.LAST_ROW-rowMin+1;
  for(let k=0;k<10;k++){
    const left=11+k*ORIGINAL_SYNC_V77.WEEK_STRIDE,width=42;
    const rg=sheet.getRange(rowMin,left,rowCount,width);
    const values=rg.getValues(),formulas=rg.getFormulas();
    for(let i=0;i<rowCount;i++)for(let j=0;j<width;j++){
      const row=rowMin+i,col=left+j;
      if(!input.has(row+':'+col)||formulas[i][j]||values[i][j]===''||values[i][j]==null)continue;
      ranges.push(sheet.getRange(row,col).getA1Notation());
    }
  }
  for(let i=0;i<ranges.length;i+=150)sheet.getRangeList(ranges.slice(i,i+150)).clearContent();
  return ranges.length;
}

/** Restore formulas accidentally erased by V7.14, never overwrite ANY user value.
 * M1: gleicher Zeilenbereich wie CleanTemplateConstants (bis LAST_ROW). */
function originalSyncRestoreMissingFormulasV715_(target,base,sheet){
  const input=new Set();originalSyncInputCellsV715_(function(row,col){input.add(row+':'+col);});
  const ops=new Map(),rowMin=ORIGINAL_SYNC_V77.STARTS[0],rowCount=ORIGINAL_SYNC_V77.LAST_ROW-rowMin+1;
  for(let k=0;k<10;k++){
    const left=11+k*ORIGINAL_SYNC_V77.WEEK_STRIDE,width=42;
    const src=base.getRange(rowMin,left,rowCount,width).getFormulas();
    const dst=sheet.getRange(rowMin,left,rowCount,width),values=dst.getValues(),formulas=dst.getFormulas();
    for(let i=0;i<rowCount;i++)for(let j=0;j<width;j++){
      const row=rowMin+i,col=left+j;
      if(!input.has(row+':'+col)||!src[i][j]||formulas[i][j]||values[i][j]!==''&&values[i][j]!=null)continue;
      const range="'"+sheet.getName().replace(/'/g,"''")+"'!"+sheet.getRange(row,col).getA1Notation();
      ops.set(range,src[i][j]);
    }
  }
  if(ops.size)originalSyncBatchWriteV79_(target,ops,'USER_ENTERED');
  return ops.size;
}

function originalSyncEnsureChartsV715_(base,sheet,warnings){
  if(base.getSheetId()===sheet.getSheetId())return;
  const src=base.getCharts(),dst=sheet.getCharts();
  if(!src.length)return;
  for(let i=0;i<src.length;i++){
    try{
      const ranges=src[i].getRanges();
      if(!ranges.length){warnings.push('Diagramm '+(i+1)+': Vorlage liefert keine auswertbare Datenreihe. Manuelle PrÃ¼fung nÃ¶tig.');continue;}
      if(dst[i]&&dst[i].getRanges().length&&dst[i].getRanges().every(function(r){return r.getSheet().getSheetId()!==base.getSheetId();}))continue;
      const builder=src[i].modify().clearRanges();
      ranges.forEach(function(r){
        builder.addRange(r.getSheet().getSheetId()===base.getSheetId()?sheet.getRange(r.getA1Notation()):r);
      });
      const ci=src[i].getContainerInfo();
      builder.setPosition(ci.getAnchorRow(),ci.getAnchorColumn(),ci.getOffsetX(),ci.getOffsetY());
      const chart=builder.build();
      if(dst[i])sheet.removeChart(dst[i]);
      sheet.insertChart(chart);
    }catch(error){warnings.push('Diagramm '+(i+1)+' konnte nicht wiederhergestellt werden: '+String(error.message||error));}
  }
}

function originalSyncPlanHashV715_(rows,week){
  const list=rows.filter(r=>Number(r.Woche)===Number(week)&&originalSyncActiveV79_(r.Aktiv))
    .map(r=>[String(r.Einheit||''),Number(r.Position),trainerBacksyncNameKeyV714_(r.Uebung),
      Number(r.Saetze_SOLL)||0,trainerBacksyncTrimV714_(repsTargetV52_(r.Wdh_SOLL)),trainerBacksyncTrimV714_(r.RIR_SOLL),
      trainerBacksyncTrimV714_(r.Muskelgruppe),trainerBacksyncTrimV714_(r.Technik),trainerBacksyncTrimV714_(r.Plan_Notiz)])
    .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return originalSyncHashV79_(list);
}
function originalSyncTrainerHashV715_(records){
  return originalSyncHashV79_(records.filter(r=>r.exercise).map(r=>[
    String(r.unit),Number(r.position),trainerBacksyncNameKeyV714_(r.exercise),Number(r.sets)||0,
    trainerBacksyncTrimV714_(r.reps),trainerBacksyncTrimV714_(r.rir),trainerBacksyncTrimV714_(r.muscle),
    trainerBacksyncTrimV714_(r.technique),trainerBacksyncTrimV714_(r.note)
  ]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
}
function originalSyncReadyKeyV715_(week){return 'SYNC_V715_READY_'+week;}
function originalSyncSourceKeyV715_(week){return 'SYNC_V715_SRC_'+week;}
function originalSyncTrainerKeyV715_(week){return 'SYNC_V715_TRAINER_'+week;}
function originalSyncReadPlanWeekV715_(target,plan,week){
  return trainerBacksyncReadWeekV714_(target,plan,week);
}
function originalSyncMatchingPlanV715_(records,plan,slots,week){
  const active=plan.filter(p=>Number(p.Woche)===week&&originalSyncActiveV79_(p.Aktiv));
  if(!active.length)return false;
  if(records.filter(r=>r.exercise).length!==active.length)return false;
  const equal=function(a,b){return trainerBacksyncTrimV714_(a)===trainerBacksyncTrimV714_(b);};
  return active.every(p=>{
    const rec=records.find(r=>String(r.unit)===String(p.Einheit)&&Number(r.position)===Number(p.Position));
    return rec
      &&trainerBacksyncNameKeyV714_(rec.exercise)===trainerBacksyncNameKeyV714_(p.Uebung)
      &&Number(rec.sets)===Number(p.Saetze_SOLL)
      &&equal(rec.reps,repsTargetV52_(p.Wdh_SOLL))
      &&equal(rec.muscle,p.Muskelgruppe)
      &&equal(rec.rir,p.RIR_SOLL)
      &&equal(rec.technique,p.Technik)
      &&equal(rec.note,p.Plan_Notiz);
  });
}

/** Never delete a coach sheet automatically. After a MANUAL deletion/recreation,
 * reset the per-week hashes so a brand-new blank template is not misidentified as a trainer edit. */
function originalSyncResetRecreatedBlockV716_(first){
  if(!Number.isInteger(first)||first<=1||(first-1)%10!==0)throw new Error('UngÃ¼ltiger Blattblock zum ZurÃ¼cksetzen: '+first);
  const p=PropertiesService.getScriptProperties();
  const keys=['SYNC_V79_BLOCK_'+first,'SYNC_V715_FORMULA_CHECK_'+first];
  for(let week=first;week<first+10;week++)keys.push(
    originalSyncReadyKeyV715_(week),originalSyncSourceKeyV715_(week),
    originalSyncTrainerKeyV715_(week),'SYNC_V715_CONFLICT_'+week);
  keys.forEach(function(key){p.deleteProperty(key);});
  const pending=trainerBacksyncReadDirtyWeeksV714_().filter(function(week){return week<first||week>=first+10;});
  if(pending.length)p.setProperty(TRAINER_BACKSYNC_V714.dirtyWeeks,JSON.stringify({weeks:pending,nonce:Utilities.getUuid()}));
  else p.deleteProperty(TRAINER_BACKSYNC_V714.dirtyWeeks);
  return {block:first+'-'+(first+9),keysCleared:keys.length};
}

function originalSyncGetSheetV79_(target,base,first){
  if(first===1)return {sheet:base,created:false};
  const name=originalSyncTenWeekNameV79_(first),existing=target.getSheetByName(name);
  if(existing)return {sheet:existing,created:false};
  const copy=base.copyTo(target);copy.setName(name);copy.setTabColor('#28598a');
  originalSyncResetRecreatedBlockV716_(first);
  originalSyncCleanTemplateConstantsV715_(copy);
  copy.getRange('AJ45').setValue(first);
  originalSyncEnsureTitlesV715_(copy,first);
  return {sheet:copy,created:true};
}

function originalSyncSetV79_(ops,sheet,row,col,value){
  const name="'"+sheet.getName().replace(/'/g,"''")+"'!"+sheet.getRange(row,col).getA1Notation();
  ops.set(name,value==null?'':value);
}

function originalSyncFillPlanV79_(ops,sheet,plans,slots,week,first,editable,warnings){
  const off=(week-first)*ORIGINAL_SYNC_V77.WEEK_STRIDE;
  const offset=ORIGINAL_SYNC_V77.INPUT_OFFSETS;
  const current=plans.filter(p=>Number(p.Woche)===week&&originalSyncActiveV79_(p.Aktiv));
  const used=new Set();
  current.forEach(p=>{
    const row=originalSyncPlanRowV79_(p,slots);if(!row){warnings.push('Planwoche '+week+': Position/Einheit nicht darstellbar: '+p.Uebung);return;}
    const key=String(p.Einheit)+'/'+String(p.Position);
    if(used.has(key)){warnings.push('Doppelte Planposition '+week+': '+key);return;}
    used.add(key);
    if(editable){
      for(const [k,field] of [['muscle','Muskelgruppe'],['exercise','Uebung'],['sets','Saetze_SOLL'],['repsGoal','Wdh_SOLL'],['rir','RIR_SOLL'],['technique','Technik'],['note','Plan_Notiz']]){
        const v=p[field];
        if(v!==undefined&&v!==null)originalSyncSetV79_(ops,sheet,row,11+off+offset[k],
          field==='Wdh_SOLL'?repsTextCanonicalV717_(v,V5.TZ):v);
      }
    }
  });
}

function originalSyncSetsForV79_(sets,plan,w,unit){
  const all=sets.filter(s=>Number(s.Woche)===w&&String(s.Einheit)===unit&&originalSyncActiveV79_(s.Aktiv));
  const stable=String(plan.Planposition_ID||'');
  let matches=stable?all.filter(s=>String(s.Planposition_ID||'')===stable):[];
  if(!matches.length)matches=all.filter(s=>Number(s.Position)===Number(plan.Position)&&String(s.Uebung_ID)===String(plan.Uebung_ID));
  if(!matches.length)return [];
  const groups=new Map();
  matches.forEach(s=>{const k=String(s.Session_ID||'IMPORT|'+String(s.Datum||''));if(!groups.has(k))groups.set(k,[]);groups.get(k).push(s);});
  const entries=[...groups.values()];
  entries.sort((a,b)=>Math.max(...a.map(s=>new Date(s.Datum).getTime()||0))-Math.max(...b.map(s=>new Date(s.Datum).getTime()||0)));
  const latest=entries[entries.length-1]||[];
  const byNr=new Map();latest.forEach(s=>{const nr=originalSyncNumV79_(s.Satz_Nr);if(nr>0)byNr.set(nr,s);});
  return [...byNr.values()].sort((a,b)=>Number(a.Satz_Nr)-Number(b.Satz_Nr));
}

/** H5 (V7.20.1): Bei mehr als zwei Gewichten wird nur das hoechste Gewicht ins
 * Trainerlayout geschrieben. Die Trainer-Notizzelle wird NICHT mehr veraendert
 * (kein Rueckfluss ueber den Rueckabgleich, kein Wachstum pro Zyklus). Die
 * uebrigen Gewichte bleiben vollstaendig im Trainingstagebuch erhalten. */
function originalSyncFillSetsV79_(ops,sheet,plans,sets,slots,week,first,editable,warnings,allowedRows){
  const offset=(week-first)*ORIGINAL_SYNC_V77.WEEK_STRIDE;
  const active=plans.filter(p=>Number(p.Woche)===week&&originalSyncActiveV79_(p.Aktiv));
  active.forEach(p=>{
    const row=originalSyncPlanRowV79_(p,slots);if(!row)return;
    if(allowedRows&&!allowedRows.has(row)){warnings.push('W'+week+': Original-Ãbungsname passt nicht zu Planposition: '+p.Uebung);return;}
    const actual=originalSyncSetsForV79_(sets,p,week,String(p.Einheit));
    if(!actual.length)return;
    const weightGroups=new Map();
    for(const s of actual){
      const w=originalSyncNumV79_(s.Gewicht_kg),reps=originalSyncNumV79_(s.Wiederholungen);
      if(w===null||reps===null){warnings.push('W'+week+' '+p.Uebung+': nichtnumerischer Satz ausgelassen.');continue;}
      const k=String(w);if(!weightGroups.has(k))weightGroups.set(k,[]);weightGroups.get(k).push(reps);
    }

    let groupsToRender = [...weightGroups];
    const weightSequence=actual.filter(x=>originalSyncNumV79_(x.Gewicht_kg)!==null).map(x=>String(originalSyncNumV79_(x.Gewicht_kg)));
    const uniqueSequence=weightSequence.filter((v,i)=>i===0||v!==weightSequence[i-1]);

    if(groupsToRender.length>2||uniqueSequence.length>2){
      const maxWeight=Math.max(...groupsToRender.map(g=>Number(g[0])));
      groupsToRender=[[String(maxWeight),weightGroups.get(String(maxWeight))]];
      warnings.push('W'+week+' '+p.Einheit+' '+p.Uebung+': mehr als zwei Gewichte, nur das hÃ¶chste ('+maxWeight+' kg) im Trainerlayout; alle SÃ¤tze im Trainingstagebuch.');
    }

    if(groupsToRender.some(v=>v[1].length>10)){
      warnings.push('W'+week+' '+p.Einheit+' '+p.Uebung+': mehr als zehn Wiederholungsfelder; bitte manuell prÃ¼fen.');return;
    }

    for(let i=0;i<2;i++){originalSyncSetV79_(ops,sheet,row+i,40+offset,'');for(let j=0;j<10;j++)originalSyncSetV79_(ops,sheet,row+i,43+offset+j,'');}

    groupsToRender.forEach(([weight,reps],i)=>{
      const r=row+i;
      originalSyncSetV79_(ops,sheet,r,40+offset,Number(weight));
      reps.forEach((rep,index)=>originalSyncSetV79_(ops,sheet,r,43+offset+index,rep));
    });
  });
}

/** M12 (V7.20.1): Wiederholung bei 429 und 5xx mit Backoff (1 s, 2 s, 4 s). */
function originalSyncBatchWriteV79_(target,operations,mode){
  if(!operations.size)return 0;
  const entries=[...operations].map(([range,value])=>({range,majorDimension:'ROWS',values:[[value]]}));
  const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(target.getId())+'/values:batchUpdate';
  for(let offset=0;offset<entries.length;offset+=400){
    const block=entries.slice(offset,offset+400);
    let attempt=0;
    for(;;){
      const response=UrlFetchApp.fetch(url,{method:'post',contentType:'application/json',headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},payload:JSON.stringify({valueInputOption:mode||'RAW',data:block}),muteHttpExceptions:true});
      const code=response.getResponseCode();
      if(code===200)break;
      if((code===429||code>=500)&&attempt<3){Utilities.sleep(1000*Math.pow(2,attempt));attempt++;continue;}
      throw new Error('Schreibfehler Google Sheets API HTTP '+code+': '+response.getContentText().slice(0,350));
    }
  }
  return entries.length;
}

function originalSyncDedupeDailyV711_(daily,warnings){
  const byDate=new Map();
  (daily||[]).forEach(function(row){
    const date=v5Iso_(row.Datum);
    if(!date){warnings.push('Check-in ohne gÃ¼ltiges Datum Ã¼bersprungen.');return;}
    let merged=byDate.get(date)||{Datum:v5Date_(row.Datum)};
    CHECKIN_ARCHIVE_HEADERS_V711.forEach(function(key){
      if(key==='Datum'||key==='Quelle_Datei_ID')return;
      const value=row[key];
      if(value!==null&&value!==undefined&&value!==''&&!(typeof value==='number'&&!isFinite(value)))merged[key]=value;
    });
    byDate.set(date,merged);
  });
  return [...byDate.values()].sort(function(a,b){return v5Iso_(a.Datum).localeCompare(v5Iso_(b.Datum));});
}

function originalSyncArchiveDailyV711_(target,sourceId,daily){
  if(!daily.length)return {rowsChanged:0,sheetCreated:false};
  const name='Checkin_Zusatzdaten';
  let sh=target.getSheetByName(name),created=false;
  if(!sh){
    sh=target.insertSheet(name);created=true;
    sh.getRange(1,1,1,CHECKIN_ARCHIVE_HEADERS_V711.length).setValues([CHECKIN_ARCHIVE_HEADERS_V711]);
    sh.getRange(1,1,1,CHECKIN_ARCHIVE_HEADERS_V711.length).setBackground('#17365d').setFontColor('#ffffff').setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  const headers=sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0].map(String);
  const positions=new Map();headers.forEach(function(k,i){positions.set(k,i);});
  CHECKIN_ARCHIVE_HEADERS_V711.forEach(function(k){
    if(positions.has(k))return;
    const col=sh.getLastColumn()+1;sh.getRange(1,col).setValue(k);positions.set(k,col-1);
  });
  const total=sh.getLastColumn(),count=Math.max(0,sh.getLastRow()-1);
  const existing=count?sh.getRange(2,1,count,total).getValues():[];
  const index=new Map();
  existing.forEach(function(r,i){
    const src=String(r[positions.get('Quelle_Datei_ID')]||'');
    const date=v5Iso_(r[positions.get('Datum')]);
    if(!src||!date)return;
    const key=src+'|'+date;
    if(index.has(key))throw new Error('Doppelte Check-in-Archivzeile '+key+'; bitte vor weiterer Synchronisierung prÃ¼fen.');
    index.set(key,i+2);
  });
  const toAppend=[];let updated=0;
  daily.forEach(function(entry){
    const day=v5Iso_(entry.Datum),key=sourceId+'|'+day,rowNo=index.get(key);
    const values=rowNo?existing[rowNo-2].slice():Array(total).fill('');
    const current={Quelle_Datei_ID:sourceId,Datum:v5Date_(entry.Datum)};
    CHECKIN_ARCHIVE_HEADERS_V711.forEach(function(h){
      if(h==='Quelle_Datei_ID'||h==='Datum')return;
      const v=entry[h];if(v!==''&&v!==null&&v!==undefined)current[h]=v;
    });
    let changed=!rowNo;
    Object.keys(current).forEach(function(h){
      const idx=positions.get(h),value=current[h];if(idx===undefined)return;
      const old=values[idx];
      const same=(value instanceof Date)?v5Iso_(old)===v5Iso_(value):old===value;
      if(!same){values[idx]=value;changed=true;}
    });
    if(!changed)return;
    if(rowNo){sh.getRange(rowNo,1,1,total).setValues([values]);updated++;}
    else {toAppend.push(values);index.set(key,sh.getLastRow()+toAppend.length);}
  });
  if(toAppend.length){
    const start=sh.getLastRow()+1;
    sh.getRange(start,1,toAppend.length,total).setValues(toAppend);
  }
  if(created||toAppend.length)sh.getRange(2,positions.get('Datum')+1,Math.max(1,sh.getLastRow()-1),1).setNumberFormat('dd.MM.yyyy');
  return {rowsChanged:updated+toAppend.length,rowsAdded:toAppend.length,sheetCreated:created};
}

function originalSyncDailyV79_(target,daily,warnings){
  const table=target.getSheetByName('Datentracker');if(!table)throw new Error('Datentracker fehlt.');
  const values=table.getRange(19,4,Math.max(1,table.getLastRow()-18),1).getValues();
  const iso=v=>{const d=v5Date_(v);return d?v5Iso_(d):'';};
  const dates=new Map();values.forEach((r,i)=>{const d=r[0] instanceof Date?iso(r[0]):'';if(d)dates.set(d,i+19);});
  const fields=[['Gewicht_kg',5],['Uhrzeit',8],['Protein_g',14],['Kohlenhydrate_g',17],['Fett_g',21],['Ballaststoffe_g',24],['Protein_Feedings',28],['Saettigung',31],['Schritte',34],['Schlaf_h',37],['Energie',40],['Einheit',44],['Ziel',47],['Ernaehrungsaenderung',50],['Notizen',53]];
  const ops=new Map();
  daily.forEach(item=>{
    const date=iso(item.Datum);const row=dates.get(date);
    if(!date){warnings.push('Tagesdatum ungÃ¼ltig: '+String(item.Datum));return;}
    if(!row){warnings.push('Datentracker enthÃ¤lt noch keine Tageszeile fÃ¼r '+date+'; Daten bleiben im Haupt-Trainingstagebuch erhalten.');return;}
    fields.forEach(([key,col])=>{const val=item[key];if(val!==''&&val!==null&&val!==undefined)originalSyncSetV79_(ops,table,row,col,val);});
  });
  return ops;
}

/** Hinweis (V7.20.1): bewusst unveraendert 32 Bit (FNV-1a). Fuer Aenderungserkennung
 * ausreichend; die Hash-Kollision wuerde nur ein Weglassen eines Abgleichs bewirken. */
function originalSyncHashV79_(value){const data=JSON.stringify(value,(k,v)=>v instanceof Date?v.toISOString():v);let h=2166136261;for(let i=0;i<data.length;i++){h^=data.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(16);}

function originalSyncExecuteV77_(automatic,force){
  const properties=PropertiesService.getScriptProperties(),id=properties.getProperty(ORIGINAL_SYNC_V77.PROP);
  if(automatic&&properties.getProperty('SYNC_V79_ACTIVATED')!=='true')return {skipped:true,reason:'Trainerformat noch nicht manuell aktiviert.'};
  if(!id)throw new Error('Originaldatei noch nicht verbunden.');
  const lease=acquireMaintenanceLeaseV718_('FORWARD_SYNC');
  if(!lease){if(automatic)return {skipped:true,reason:'MAINTENANCE_BUSY'};throw new Error('Synchronisierung lÃ¤uft bereits. Bitte spÃ¤ter erneut versuchen.');}
  try{
    const source=installedSpreadsheetV5_(),target=SpreadsheetApp.openById(id);
    if(source.getId()===target.getId())throw new Error('Quelle und Ziel identisch.');
    originalSyncValidateTargetV77_(target);
    repsTextEnsureSourceOnceV717_(source);
    const plan=originalSyncIndexV79_(requireSheetV5_(source,'Trainingsplan_Coach'));
    const sets=originalSyncIndexV79_(requireSheetV5_(source,'Trainingssaetze'));
    const weekly=new Set(plan.map(p=>Number(p.Woche)).concat(sets.map(s=>Number(s.Woche))).filter(w=>Number.isInteger(w)&&w>0));
    if(!weekly.size)throw new Error('Keine Trainingstagebuch-Wochen gefunden.');
    const base=originalSyncOriginalSheetV79_(target),warn=[],changed=[];
    repsTextEnsureTrainerOnceV717_(target,base);
    const max=Math.max(...weekly);
    if(max>10000)throw new Error('UngÃ¼ltige Wochenzahl: '+max);
    for(let first=1;first<=max;first+=10){
      const needed=[...weekly].some(w=>w>=first&&w<first+10);if(!needed)continue;
      const slots=originalSyncUnitSlotsV79_(plan,first,first+9);
      const sheetName=first===1?base.getName():originalSyncTenWeekNameV79_(first);
      const oldSheet=target.getSheetByName(sheetName);
      const blockProperty='SYNC_V79_BLOCK_'+first;
      let previous=JSON.parse(properties.getProperty(blockProperty)||'{}');
      const hashes={};let weeks=[];
      for(let week=first;week<first+10;week++){
        if(!weekly.has(week))continue;
        hashes[week]=originalSyncHashV79_([plan.filter(p=>Number(p.Woche)===week),sets.filter(s=>Number(s.Woche)===week)]);
        if(force||!oldSheet||hashes[week]!==previous[week])weeks.push(week);
      }
      if(first>1&&oldSheet&&properties.getProperty('SYNC_V715_FORMULA_CHECK_'+first)!=='true')
        weeks=[...weekly].filter(w=>w>=first&&w<first+10);
      if(!weeks.length){
        if(oldSheet&&first>1){
          originalSyncEnsureTitlesV715_(oldSheet,first);
          repsTextEnsureTrainerOnceV717_(target,oldSheet);
        }
        changed.push({sheet:sheetName,cells:0,unchanged:true});continue;
      }
      const result=originalSyncGetSheetV79_(target,base,first);
      const ops=new Map(), safeWeeks=[], conflicted=[];
      if(result.created){
        previous={};
        slots.forEach((name,i)=>result.sheet.getRange(ORIGINAL_SYNC_V77.STARTS[i]-2,1).setValue(name));
      }
      if(first>1){
        originalSyncEnsureTitlesV715_(result.sheet,first);
        if(properties.getProperty('SYNC_V715_FORMULA_CHECK_'+first)!=='true'){
          const restored=result.created?0:originalSyncRestoreMissingFormulasV715_(target,base,result.sheet);
          if(restored)warn.push(result.sheet.getName()+': '+restored+' fehlende Formeln restauriert.');
          originalSyncEnsureChartsV715_(base,result.sheet,warn);
          properties.setProperty('SYNC_V715_FORMULA_CHECK_'+first,'true');
        }
        repsTextEnsureTrainerOnceV717_(target,result.sheet);
      }
      for(const week of weeks){
        if(first>1){
          const records=originalSyncReadPlanWeekV715_(target,plan,week);
          const existing=records.filter(r=>r.exercise);
          const previousSource=properties.getProperty(originalSyncSourceKeyV715_(week));
          const previousTrainer=properties.getProperty(originalSyncTrainerKeyV715_(week));
          const sourceHash=originalSyncPlanHashV715_(plan,week);
          const trainerHash=originalSyncTrainerHashV715_(records);
          const ready=properties.getProperty(originalSyncReadyKeyV715_(week))==='true';
          if(properties.getProperty('SYNC_V715_CONFLICT_'+week)) {
            if(originalSyncMatchingPlanV715_(records,plan,slots,week)){
              properties.deleteProperty('SYNC_V715_CONFLICT_'+week);
              properties.setProperty(originalSyncTrainerKeyV715_(week),trainerHash);
              properties.setProperty(originalSyncSourceKeyV715_(week),sourceHash);
            }else{
              warn.push('W'+week+': offener Ãnderungskonflikt. Trainerwerte prÃ¼fen und widersprÃ¼chliche Ãnderungen zurÃ¼cknehmen.');
              conflicted.push(week);continue;
            }
          }
          if(ready){
            if(previousTrainer&&trainerHash!==previousTrainer){
              trainerBacksyncStoreDirtyWeeksV714_([week]);
              warn.push('W'+week+': TrainerÃ¤nderung erkannt, VorwÃ¤rtsabgleich ausgesetzt. Zuerst rÃ¼cksynchronisieren.');
              conflicted.push(week);continue;
            }
          }else if(!result.created&&existing.length&&!originalSyncMatchingPlanV715_(records,plan,slots,week)){
            warn.push('W'+week+': vorhandene Trainer-Planwerte weichen ab. Keine automatische Ãberschreibung; manuelle PrÃ¼fung erforderlich.');
            conflicted.push(week);continue;
          }
        }
        if(!result.created){
          const actualSafety=trainerActualForwardSafeV719_(target,result.sheet,plan,sets,week);
          if(!actualSafety.safe){
            warn.push('W'+week+': '+actualSafety.reason+' Vorwaertsabgleich gesperrt.');
            conflicted.push(week);continue;
          }
        }
        safeWeeks.push(week);
        let allowed=null;
        if(first===1){
          allowed=new Set();
          const off=(week-first)*ORIGINAL_SYNC_V77.WEEK_STRIDE;
          const col=15+off;
          const names=result.sheet.getRange(50,col,ORIGINAL_SYNC_V77.LAST_ROW-49,1).getDisplayValues();
          plan.filter(p=>Number(p.Woche)===week&&originalSyncActiveV79_(p.Aktiv)).forEach(p=>{
            const row=originalSyncPlanRowV79_(p,slots);
            if(row===null)return;
            const previousName=String(names[row-50]&&names[row-50][0]||'').trim().toLocaleLowerCase();
            const wanted=String(p.Uebung||'').trim().toLocaleLowerCase();
            if(!previousName||previousName===wanted)allowed.add(row);
          });
        }
        originalSyncFillPlanV79_(ops,result.sheet,plan,slots,week,first,first>1,warn);
        originalSyncFillSetsV79_(ops,result.sheet,plan,sets,slots,week,first,first>1,warn,allowed);
      }
      const count=originalSyncBatchWriteV79_(target,ops);
      safeWeeks.forEach(function(week){
        if(first>1){
          const records=originalSyncReadPlanWeekV715_(target,plan,week);
          if(!originalSyncMatchingPlanV715_(records,plan,slots,week)){
            warn.push('W'+week+': Planverifikation fehlgeschlagen. RÃ¼cksynchronisierung bleibt gesperrt.');
            return;
          }
          properties.setProperty(originalSyncReadyKeyV715_(week),'true');
          properties.setProperty(originalSyncSourceKeyV715_(week),originalSyncPlanHashV715_(plan,week));
          properties.setProperty(originalSyncTrainerKeyV715_(week),originalSyncTrainerHashV715_(records));
          properties.deleteProperty('SYNC_V715_CONFLICT_'+week);
        }
        previous[week]=hashes[week];
        try{
          const latest=trainerActualReadWeekV719_(source,target,plan,week);
          if(latest.some(e=>e.error))warn.push('W'+week+': Istwert-Referenz nicht aktualisiert (Uebungszuordnung bitte pruefen).');
          else properties.setProperty(TRAINER_ACTUAL_V719.baseline+week,trainerActualReadHashV719_(latest));
        }catch(error){warn.push('W'+week+': Istwert-Referenz konnte nicht erstellt werden: '+String(error));}
      });
      properties.setProperty(blockProperty,JSON.stringify(previous));
      changed.push({sheet:result.sheet.getName(),cells:count,created:result.created,skippedWeeks:conflicted});
    }
    const dailyRaw=originalSyncIndexV79_(requireSheetV5_(source,'Tagesdaten'));
    const daily=originalSyncDedupeDailyV711_(dailyRaw,warn);
    const dailyHash=originalSyncHashV79_(daily);
    if(force||dailyHash!==properties.getProperty('SYNC_V711_DAILY_HASH')){
      const archive=originalSyncArchiveDailyV711_(target,source.getId(),daily);
      changed.push({sheet:'Checkin_Zusatzdaten',rows:archive.rowsChanged,created:archive.sheetCreated});
      const dailyOps=originalSyncDailyV79_(target,daily,warn);
      const dailyCells=originalSyncBatchWriteV79_(target,dailyOps);
      changed.push({sheet:'Datentracker',cells:dailyCells});
      properties.setProperty('SYNC_V711_DAILY_HASH',dailyHash);
    }
    const reviewWeeks=[...new Set(changed.flatMap(x=>x.skippedWeeks||[]))];
    const status={date:new Date().toISOString(),mode:automatic?'event':'manual',ok:reviewWeeks.length===0,reviewRequired:reviewWeeks.length>0,blockedWeeks:reviewWeeks,worksheets:changed,warnings:warn.slice(0,40),warningCount:warn.length};
    properties.setProperty('SYNC_ORIGINAL_V79_LAST',JSON.stringify(status));
    if(!automatic&&status.ok)properties.setProperty('SYNC_V79_ACTIVATED','true');
    return {ok:status.ok,message:(status.ok?'Trainerformat und Tages-Check-ins synchronisiert: ':'Teilweise synchronisiert, gesperrte Wochen prÃ¼fen: ')+changed.reduce((sum,x)=>sum+(x.cells||0),0)+' Zellen in '+changed.length+' Trainingsplan-BlÃ¤ttern. Hinweise: '+warn.length,details:status};
  }catch(e){properties.setProperty('SYNC_ORIGINAL_V79_LAST',JSON.stringify({ok:false,date:new Date().toISOString(),error:String(e.message||e)}));throw e;}
  finally{releaseMaintenanceLeaseV718_(lease);}
}


/** Read-only verification; never edits the coach file. */
function VERIFY_TRAINER_LAYOUT_V715(){
  const props=PropertiesService.getScriptProperties(),id=props.getProperty(ORIGINAL_SYNC_V77.PROP);
  if(!id)throw new Error('Trainerdatei ist nicht verbunden.');
  const src=installedSpreadsheetV5_(),target=SpreadsheetApp.openById(id),base=originalSyncOriginalSheetV79_(target);
  const plan=originalSyncIndexV79_(requireSheetV5_(src,'Trainingsplan_Coach'));
  const max=Math.max(1,...plan.map(x=>Number(x.Woche)||0));
  const report=[];
  for(let first=11;first<=max;first+=10){
    const sheet=target.getSheetByName(originalSyncTenWeekNameV79_(first));
    if(!sheet){report.push({week:first+'-'+(first+9),status:'FEHLT'});continue;}
    const titles=originalSyncTitleAnchorsV715_().map((col,k)=>({expected:first+k,actual:String(sheet.getRange(3,col).getDisplayValue()||'')}));
    const incorrectTitles=titles.filter((x)=>!x.actual.includes('WOCHE '+x.expected));
    const charts=sheet.getCharts(),referenceCharts=base.getCharts();
    const brokenCharts=referenceCharts.filter((ch,i)=>ch.getRanges().length>0&&(!charts[i]||charts[i].getRanges().length===0)).length;
    const complete=[];
    for(let week=first;week<first+10;week++){
      const active=plan.filter(r=>Number(r.Woche)===week&&originalSyncActiveV79_(r.Aktiv));
      if(!active.length)continue;
      const records=trainerBacksyncReadWeekV714_(target,plan,week);
      complete.push({week:week,planRows:active.length,valid:originalSyncMatchingPlanV715_(records,plan,null,week),backSyncReady:props.getProperty(originalSyncReadyKeyV715_(week))==='true',conflict:props.getProperty('SYNC_V715_CONFLICT_'+week)||''});
    }
    report.push({sheet:sheet.getName(),week:first+'-'+(first+9),incorrectTitles:incorrectTitles,
      charts:charts.length,referenceCharts:referenceCharts.length,missingChartSeries:brokenCharts,
      weeks:complete,status:incorrectTitles.length||brokenCharts||complete.some(x=>!x.valid)?'PRUEFEN':'OK'});
  }
  Logger.log(JSON.stringify(report));return report;
}


// =================== TrainerBacksync.gs ===================

const TRAINER_BACKSYNC_V714 = Object.freeze({
  enabled: 'V714_TRAINER_BACKSYNC_ENABLED',
  dirtyWeeks: 'V714_TRAINER_DIRTY_WEEKS',
  lastResult: 'V714_TRAINER_BACKSYNC_LAST',
  handler: 'HANDLE_TRAINER_PLAN_EDIT_V714',
  auditSheet: 'Trainer_Plan_Aenderungen',
  maxWeeksPerRun: 30,
  auditHeaders: Object.freeze([
    'Zeitpunkt','Trainerdatei_ID','Trainerblatt','Woche','Einheit','Position',
    'Aktion','Plan_ID','GeÃ¤nderte_Felder','Vorher','Nachher','Status','Hinweis'
  ])
});

function trainerBacksyncTriggerSourceIdV714_(trigger) {
  try { return typeof trigger.getTriggerSourceId === 'function' ? String(trigger.getTriggerSourceId() || '') : ''; }
  catch (error) { return ''; }
}

function trainerBacksyncTriggersV714_() {
  return ScriptApp.getProjectTriggers().filter(function(trigger) {
    return trigger.getHandlerFunction() === TRAINER_BACKSYNC_V714.handler;
  });
}

function trainerBacksyncRemoveTriggersV714_() {
  const triggers = trainerBacksyncTriggersV714_();
  triggers.forEach(function(trigger) { ScriptApp.deleteTrigger(trigger); });
  return triggers.length;
}

function trainerBacksyncEnsureTriggerV714_() {
  const props = PropertiesService.getScriptProperties();
  const targetId = props.getProperty(ORIGINAL_SYNC_V77.PROP);
  if (!targetId) return { installed: false, reason: 'NOT_CONNECTED', count: 0 };

  const target = SpreadsheetApp.openById(targetId);
  const triggers = trainerBacksyncTriggersV714_();
  const matching = [];
  triggers.forEach(function(trigger) {
    const sourceId = trainerBacksyncTriggerSourceIdV714_(trigger);
    if (!sourceId || sourceId === targetId) matching.push(trigger);
    else ScriptApp.deleteTrigger(trigger);
  });
  matching.slice(1).forEach(function(trigger) { ScriptApp.deleteTrigger(trigger); });
  if (!matching.length) {
    ScriptApp.newTrigger(TRAINER_BACKSYNC_V714.handler).forSpreadsheet(target).onEdit().create();
  }
  return { installed: true, targetId: targetId, count: 1 };
}

function trainerBacksyncBlockFirstWeekV714_(target, sheet) {
  const base = originalSyncOriginalSheetV79_(target);
  if (sheet.getSheetId() === base.getSheetId()) return 1;
  const match = String(sheet.getName()).match(/^Trainingsplan Woche\s+(\d+)\s*-\s*(\d+)$/i);
  if (!match) return null;
  const first = Number(match[1]), last = Number(match[2]);
  if (!Number.isInteger(first) || !Number.isInteger(last) || last !== first + 9) return null;
  return first;
}

function trainerBacksyncRangeTouchesPlanRowV714_(range) {
  const firstRow = range.getRow(), lastRow = range.getLastRow();
  return ORIGINAL_SYNC_V77.STARTS.some(function(start) {
    for (let position = 0; position < 13; position++) {
      const row = start + position * 2;
      if (row >= firstRow && row <= lastRow) return true;
    }
    return false;
  });
}

function trainerBacksyncWeeksFromEditV714_(target, sheet, range) {
  const first = trainerBacksyncBlockFirstWeekV714_(target, sheet);
  if (first === null || !trainerBacksyncRangeTouchesPlanRowV714_(range)) return [];
  const firstCol = range.getColumn(), lastCol = range.getLastColumn();
  const weeks = [];
  const spans = [
    [0, 3],   // Muskelgruppe K:N
    [4, 11],  // Ãbung O:V
    [12, 13], // SÃ¤tze W:X
    [15, 18], // Wiederholungen Z:AC
    [19, 19], // RIR AD
    [21, 25], // Technik AF:AJ
    [26, 28]  // Notiz AK:AM
  ];
  for (let index = 0; index < 10; index++) {
    const baseCol = 11 + index * ORIGINAL_SYNC_V77.WEEK_STRIDE;
    const touches = spans.some(function(span) {
      const start = baseCol + span[0], end = baseCol + span[1];
      return start <= lastCol && end >= firstCol;
    });
    if (touches) weeks.push(first + index);
  }
  return weeks;
}

/** H7 (V7.20.1): Dirty-Wochen als {weeks, nonce}. Die Nonce aendert sich bei jedem
 * Schreibvorgang, sodass ein Vergleich vor dem Loeschen ein waehrend der Verarbeitung
 * erneut gemeldetes Signal erkennt. Das alte Array-Format wird weiter gelesen. */
function trainerBacksyncReadDirtyWeeksV714_() {
  const raw = PropertiesService.getScriptProperties().getProperty(TRAINER_BACKSYNC_V714.dirtyWeeks);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw), values = Array.isArray(parsed) ? parsed : (parsed && parsed.weeks);
    return Array.isArray(values) ? values.map(Number).filter(function(w) { return Number.isInteger(w) && w > 0; }) : [];
  } catch (error) { return []; }
}

function trainerBacksyncStoreDirtyWeeksV714_(weeks) {
  return withPropsLockV7201_(function() {
    const merged = new Set(trainerBacksyncReadDirtyWeeksV714_());
    (weeks || []).forEach(function(week) {
      week = Number(week);
      if (Number.isInteger(week) && week > 0) merged.add(week);
    });
    const sorted = [...merged].sort(function(a, b) { return a - b; });
    if (sorted.length) PropertiesService.getScriptProperties().setProperty(TRAINER_BACKSYNC_V714.dirtyWeeks, JSON.stringify({ weeks: sorted, nonce: Utilities.getUuid() }));
    return sorted;
  });
}

function HANDLE_TRAINER_PLAN_EDIT_V714(e) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(TRAINER_BACKSYNC_V714.enabled) !== 'true') return;
  if (!e || !e.range || !e.source) return;
  const targetId = props.getProperty(ORIGINAL_SYNC_V77.PROP);
  if (!targetId || String(e.source.getId()) !== String(targetId)) return;

  const target = e.source, sheet = e.range.getSheet();
  const weeks = trainerBacksyncWeeksFromEditV714_(target, sheet, e.range);
  const actualWeeks = trainerActualWeeksFromEditV719_(target, sheet, e.range);
  if (!weeks.length && !actualWeeks.length) return;
  if(weeks.length){
    const firstCol=e.range.getColumn(),lastCol=e.range.getLastColumn();
    const info=trainerBacksyncBlockFirstWeekV714_(target,sheet);
    const repWeeks=weeks.filter(function(week){
      const col=26+(week-info)*ORIGINAL_SYNC_V77.WEEK_STRIDE;
      return firstCol<=col+3&&lastCol>=col;
    });
    repWeeks.forEach(function(week){repsTextRepairTrainerSheetV717_(target,sheet,week,week);});
    trainerBacksyncStoreDirtyWeeksV714_(weeks);
  }
  if(actualWeeks.length)trainerActualStoreDirtyV719_(actualWeeks);
  props.deleteProperty(EVENT_SYNC_V713.retry);
  scheduleOneShotUpdateV713_();
}

function trainerBacksyncSheetForWeekV714_(target, week) {
  const first = 1 + Math.floor((Number(week) - 1) / 10) * 10;
  if (first === 1) return { sheet: originalSyncOriginalSheetV79_(target), first: first };
  return { sheet: target.getSheetByName(originalSyncTenWeekNameV79_(first)), first: first };
}

function trainerBacksyncTrimV714_(value) {
  return String(value == null ? '' : value).replace(/\u00a0/g, ' ').trim();
}

function trainerBacksyncNameKeyV714_(value) {
  return trainerBacksyncTrimV714_(value).toLocaleLowerCase('de-DE').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
}

function trainerBacksyncReadWeekV714_(target, sourcePlan, week) {
  const info = trainerBacksyncSheetForWeekV714_(target, week);
  if (!info.sheet) throw new Error('Trainerblatt fÃ¼r Woche ' + week + ' fehlt. Zuerst den VorwÃ¤rtsabgleich ausfÃ¼hren.');
  const off = (Number(week) - info.first) * ORIGINAL_SYNC_V77.WEEK_STRIDE;
  if (off < 0 || off > 9 * ORIGINAL_SYNC_V77.WEEK_STRIDE) throw new Error('UngÃ¼ltiger Wochenoffset: ' + week);

  const slots = originalSyncUnitSlotsV79_(sourcePlan, info.first, info.first + 9);
  const rowMin = ORIGINAL_SYNC_V77.STARTS[0];
  const rowMax = ORIGINAL_SYNC_V77.STARTS[ORIGINAL_SYNC_V77.STARTS.length - 1] + 24;
  const rowCount = rowMax - rowMin + 1;
  const startCol = 11 + off, width = 29;
  const range = info.sheet.getRange(rowMin, startCol, rowCount, width);
  const raw = range.getValues(), display = range.getDisplayValues();
  const records = [];

  function cell(row, absoluteCol, formatted) {
    const r = row - rowMin, c = absoluteCol - startCol;
    return formatted ? display[r][c] : raw[r][c];
  }

  ORIGINAL_SYNC_V77.STARTS.forEach(function(start, slotIndex) {
    const unit = String(slots[slotIndex] || 'ABCDEFG'[slotIndex]);
    for (let position = 1; position <= 13; position++) {
      const row = start + (position - 1) * 2;
      const exercise = trainerBacksyncTrimV714_(cell(row, 15 + off, true));
      const muscle = trainerBacksyncTrimV714_(cell(row, 11 + off, true));
      const setsRaw = cell(row, 23 + off, false);
      const repsRaw = cell(row, 26 + off, false);
      const repsDisplay = trainerBacksyncTrimV714_(cell(row, 26 + off, true));
      const rirRaw = cell(row, 30 + off, false);
      const technique = trainerBacksyncTrimV714_(cell(row, 32 + off, true));
      const note = trainerBacksyncTrimV714_(cell(row, 37 + off, true));
      const setsNumber = originalSyncNumV79_(setsRaw);
      let rir = originalSyncNumV79_(rirRaw);
      if (rir === null) rir = trainerBacksyncTrimV714_(cell(row, 30 + off, true));
      const reps = repsTextCanonicalV717_(repsRaw || repsDisplay, target.getSpreadsheetTimeZone(), repsDisplay);
      records.push({
        sheetName: info.sheet.getName(), row: row, week: Number(week), unit: unit,
        position: position, muscle: muscle, exercise: exercise,
        sets: setsNumber, reps: trainerBacksyncTrimV714_(reps), rir: rir,
        technique: technique, note: note
      });
    }
  });
  return records;
}

function trainerBacksyncHasRecordedSetsV714_(sets, planRow) {
  const stable = String(planRow.Planposition_ID || '');
  return sets.some(function(set) {
    if (Number(set.Woche) !== Number(planRow.Woche) || !originalSyncActiveV79_(set.Aktiv)) return false;
    if (stable && String(set.Planposition_ID || '') === stable) return true;
    return Number(set.Position) === Number(planRow.Position) && String(set.Uebung_ID || '') === String(planRow.Uebung_ID || '');
  });
}

function trainerBacksyncComparableV714_(row) {
  return {
    Woche: Number(row.Woche), Einheit: String(row.Einheit || ''), Position: Number(row.Position),
    Muskelgruppe: trainerBacksyncTrimV714_(row.Muskelgruppe), Uebung: trainerBacksyncTrimV714_(row.Uebung),
    Saetze_SOLL: originalSyncNumV79_(row.Saetze_SOLL), Wdh_SOLL: trainerBacksyncTrimV714_(repsTargetV52_(row.Wdh_SOLL)),
    RIR_SOLL: row.RIR_SOLL == null ? '' : row.RIR_SOLL,
    Technik: trainerBacksyncTrimV714_(row.Technik), Plan_Notiz: trainerBacksyncTrimV714_(row.Plan_Notiz),
    Aktiv: originalSyncActiveV79_(row.Aktiv)
  };
}

function trainerBacksyncDiffFieldsV714_(before, after) {
  return Object.keys(after).filter(function(key) {
    return JSON.stringify(before[key]) !== JSON.stringify(after[key]);
  });
}

/** Pure merge routine, also used by the local regression tests. */
function trainerBacksyncMergeWeekV714_(planRows, setRows, records, week, uuidFactory) {
  uuidFactory = uuidFactory || function(prefix) { return prefix + Utilities.getUuid(); };
  const output = planRows.map(function(row) { return Object.assign({}, row); });
  const changes = [], warnings = [], additions = [];
  const weekRows = output.filter(function(row) { return Number(row.Woche) === Number(week); });
  const units = [...new Set(records.map(function(record) { return String(record.unit); }))];

  units.forEach(function(unit) {
    const source = weekRows.filter(function(row) { return String(row.Einheit) === unit; });
    const targets = records.filter(function(record) { return String(record.unit) === unit; });
    const nonblank = targets.filter(function(record) { return !!record.exercise; }).sort(function(a, b) { return a.position - b.position; });
    const matched = new Set();

    nonblank.forEach(function(record) {
      const validSets = Number.isInteger(Number(record.sets)) && Number(record.sets) >= 1 && Number(record.sets) <= 20;
      if (!validSets || !record.reps) {
        warnings.push('W' + week + ' ' + unit + ' Position ' + record.position + ': Ãbung nicht Ã¼bernommen; SÃ¤tze oder Wiederholungsziel fehlen.');
        return;
      }
      const exact = source.find(function(row) { return Number(row.Position) === Number(record.position) && !matched.has(String(row.Plan_ID)); });
      let match = null, action = 'UPDATED';
      if (exact && trainerBacksyncNameKeyV714_(exact.Uebung) === trainerBacksyncNameKeyV714_(record.exercise)) {
        match = exact;
      } else {
        const sameName = source.filter(function(row) {
          return !matched.has(String(row.Plan_ID)) && trainerBacksyncNameKeyV714_(row.Uebung) === trainerBacksyncNameKeyV714_(record.exercise);
        });
        if (sameName.length === 1) { match = sameName[0]; action = 'MOVED'; }
        else if (exact) { match = exact; action = 'REPLACED'; }
      }

      if (!match) {
        const added = {
          Plan_ID: uuidFactory('P-'), Woche: Number(week), Einheit: unit,
          Wochentag: '', Einheitsname: unit, Uebung_ID: uuidFactory('E-'), Position: Number(record.position),
          Muskelgruppe: record.muscle, Uebung: record.exercise, Saetze_SOLL: Number(record.sets),
          Wdh_SOLL: record.reps, Gewicht_SOLL_kg: '', RIR_SOLL: record.rir,
          Technik: record.technique, Plan_Notiz: record.note, Aktiv: true,
          Qualitaetsflags: '', Planposition_ID: uuidFactory('PP-')
        };
        output.push(added);weekRows.push(added);source.push(added);additions.push(added);matched.add(String(added.Plan_ID));
        changes.push({ action: 'ADDED', planId: added.Plan_ID, before: null, after: trainerBacksyncComparableV714_(added), fields: Object.keys(trainerBacksyncComparableV714_(added)), record: record });
        return;
      }

      matched.add(String(match.Plan_ID));
      const before = trainerBacksyncComparableV714_(match);
      const exerciseChanged = trainerBacksyncNameKeyV714_(match.Uebung) !== trainerBacksyncNameKeyV714_(record.exercise);
      const after = Object.assign({}, match, {
        Position: Number(record.position), Muskelgruppe: record.muscle||match.Muskelgruppe, Uebung: record.exercise,
        Saetze_SOLL: Number(record.sets), Wdh_SOLL: record.reps,
        RIR_SOLL: record.rir!==''&&record.rir!==null&&record.rir!==undefined?record.rir:match.RIR_SOLL,
        Technik: record.technique||match.Technik, Plan_Notiz: record.note||match.Plan_Notiz, Aktiv: true
      });
      if (exerciseChanged) {
        after.Uebung_ID = uuidFactory('E-');
        after.Planposition_ID = uuidFactory('PP-');
      }
      const comparableAfter = trainerBacksyncComparableV714_(after);
      const fields = trainerBacksyncDiffFieldsV714_(before, comparableAfter);
      if (!fields.length) return;
      if (trainerBacksyncHasRecordedSetsV714_(setRows, match)) {
        warnings.push('W' + week + ' ' + unit + ' Position ' + match.Position + ': Ãnderung blockiert, da bereits TrainingssÃ¤tze vorhanden sind. Bitte eine spÃ¤tere Woche Ã¤ndern.');
        changes.push({ action: 'BLOCKED', planId: match.Plan_ID, before: before, after: comparableAfter, fields: fields, record: record, status: 'BLOCKED_RECORDED_SETS' });
        return;
      }
      Object.keys(after).forEach(function(key) { match[key] = after[key]; });
      changes.push({ action: action, planId: match.Plan_ID, before: before, after: comparableAfter, fields: fields, record: record });
    });
    // Blank cells are NEVER interpreted as an instruction to deactivate a plan.
  });
  return { rows: output, additions: additions, changes: changes, warnings: warnings };
}

function trainerBacksyncAuditSheetV714_(ss) {
  let sheet = ss.getSheetByName(TRAINER_BACKSYNC_V714.auditSheet);
  if (!sheet) {
    sheet = ss.insertSheet(TRAINER_BACKSYNC_V714.auditSheet);
    sheet.getRange(1, 1, 1, TRAINER_BACKSYNC_V714.auditHeaders.length).setValues([TRAINER_BACKSYNC_V714.auditHeaders]);
    sheet.getRange(1, 1, 1, TRAINER_BACKSYNC_V714.auditHeaders.length).setBackground('#17365d').setFontColor('#ffffff').setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.hideSheet();
  }
  return sheet;
}

function trainerBacksyncWriteAuditV714_(ss, targetId, changes) {
  if (!changes.length) return;
  const sheet = trainerBacksyncAuditSheetV714_(ss);
  const rows = changes.map(function(change) {
    const record = change.record || {};
    return [new Date(), targetId, record.sheetName || '', Number(record.week || 0), String(record.unit || ''), Number(record.position || 0),
      change.action, String(change.planId || ''), (change.fields || []).join(', '),
      change.before ? JSON.stringify(change.before) : '', change.after ? JSON.stringify(change.after) : '',
      change.status || 'APPLIED', change.status === 'BLOCKED_RECORDED_SETS' ? 'Historische bzw. bereits erfasste SÃ¤tze schÃ¼tzen die Planposition.' : ''];
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, TRAINER_BACKSYNC_V714.auditHeaders.length).setValues(rows);
  sheet.getRange(2, 1, Math.max(1, sheet.getLastRow() - 1), 1).setNumberFormat('dd.MM.yyyy HH:mm:ss');
}

/** Pure two-way conflict predicate. */
function trainerBacksyncConcurrentEditV716_(oldSource,oldTrainer,nowSource,nowTrainer){
  return !!oldSource&&!!oldTrainer&&oldSource!==nowSource&&oldTrainer!==nowTrainer;
}

function trainerBacksyncExecuteV714_(weeks, automatic) {
  const props = PropertiesService.getScriptProperties();
  const targetId = props.getProperty(ORIGINAL_SYNC_V77.PROP);
  if (!targetId) throw new Error('Trainerdatei noch nicht verbunden.');
  const uniqueWeeks = [...new Set((weeks || []).map(Number).filter(function(week) { return Number.isInteger(week) && week > 0; }))].sort(function(a, b) { return a - b; });
  if (!uniqueWeeks.length) return { status: 'SKIPPED', reason: 'NO_WEEKS' };
  if (uniqueWeeks.length > TRAINER_BACKSYNC_V714.maxWeeksPerRun) throw new Error('Zu viele Wochen in einem RÃ¼cksynchronisierungslauf: ' + uniqueWeeks.length);

  const lease=acquireMaintenanceLeaseV718_('REVERSE_SYNC');
  if(!lease)throw new Error('RÃ¼cksynchronisierung wird verschoben: Wartung oder Synchronisierung lÃ¤uft bereits.');
  try {
    const source = installedSpreadsheetV5_(), target = SpreadsheetApp.openById(targetId);
    originalSyncValidateTargetV77_(target);
    const planSheet = requireSheetV5_(source, 'Trainingsplan_Coach');
    const planRows = originalSyncIndexV79_(planSheet);
    const setRows = originalSyncIndexV79_(requireSheetV5_(source, 'Trainingssaetze'));
    let current = planRows.map(function(row) { return Object.assign({}, row); });
    const allChanges = [], allWarnings = [];

    uniqueWeeks.forEach(function(week) {
      if(week>10&&props.getProperty(originalSyncReadyKeyV715_(week))!=='true'){
        throw new Error('W'+week+': VorwÃ¤rtsabgleich und PlanprÃ¼fung fehlen. RÃ¼cksynchronisierung aus SicherheitsgrÃ¼nden gesperrt.');
      }
      const records = trainerBacksyncReadWeekV714_(target, current, week);
      if(week>10){
        const oldSource=props.getProperty(originalSyncSourceKeyV715_(week));
        const oldTrainer=props.getProperty(originalSyncTrainerKeyV715_(week));
        const nowSource=originalSyncPlanHashV715_(current,week);
        const nowTrainer=originalSyncTrainerHashV715_(records);
        if(!oldSource||!oldTrainer){
          throw new Error('W'+week+': Sicherheitsreferenz fehlt. Zuerst VorwÃ¤rtsabgleich/PlanprÃ¼fung ausfÃ¼hren.');
        }
        if(trainerBacksyncConcurrentEditV716_(oldSource,oldTrainer,nowSource,nowTrainer)){
          const message='W'+week+': Trainer und App haben denselben Wochenplan unabhÃ¤ngig geÃ¤ndert. Keine Seite wurde Ã¼berschrieben; Ãnderungen manuell abgleichen.';
          props.setProperty('SYNC_V715_CONFLICT_'+week,message);
          throw new Error(message);
        }
      }
      const result = trainerBacksyncMergeWeekV714_(current, setRows, records, week);
      current = result.rows;
      allChanges.push.apply(allChanges, result.changes);
      allWarnings.push.apply(allWarnings, result.warnings);
    });

    withLockV5_(function(){
      const live=originalSyncIndexV79_(planSheet);
      uniqueWeeks.forEach(function(week){
        if(originalSyncPlanHashV715_(live,week)!==originalSyncPlanHashV715_(planRows,week)){
          const message='W'+week+': Trainingsplan wurde wÃ¤hrend der RÃ¼cksynchronisierung geÃ¤ndert. Keine automatische Ãberschreibung.';
          props.setProperty('SYNC_V715_CONFLICT_'+week,message);
          throw new Error(message);
        }
      });
      repsTextEnsureSourceOnceV717_(source);
      const headers = headersV5_(planSheet), map = headerMapV5_(headers);
      const existingCount = planSheet.getLastRow() > 1 ? planSheet.getLastRow() - 1 : 0;
      const existingById = new Map();
      current.forEach(function(row) { if (row.Plan_ID) existingById.set(String(row.Plan_ID), row); });
      const originalRows = existingCount ? planSheet.getRange(2, 1, existingCount, headers.length).getValues() : [];
      const changedIds = new Set(allChanges.filter(function(change) { return change.action !== 'ADDED' && change.action !== 'BLOCKED'; }).map(function(change) { return String(change.planId); }));
      originalRows.forEach(function(row, index) {
        const id = String(row[map.Plan_ID] || '');
        if (!changedIds.has(id)) return;
        const object = existingById.get(id); if (!object) return;
        // H4: Trainerzellen koennen Formelzeichen enthalten, vor dem Schreiben bereinigen.
        const values = headers.map(function(header) { return cellV7201_(header, object[header] == null ? '' : object[header]); });
        planSheet.getRange(index + 2, 1, 1, headers.length).setValues([values]);
      });
      const addedRows = allChanges.filter(function(change) { return change.action === 'ADDED'; }).map(function(change) { return existingById.get(String(change.planId)); }).filter(Boolean);
      if (addedRows.length) appendObjectsV5_(source, 'Trainingsplan_Coach', addedRows);
    });

    trainerBacksyncWriteAuditV714_(source, targetId, allChanges);
    uniqueWeeks.forEach(function(week){
      const blocked=allChanges.some(function(change){return change.action==='BLOCKED'&&Number(change.record&&change.record.week)===week;});
      if(blocked){
        props.setProperty('SYNC_V715_CONFLICT_'+week,'TrainerÃ¤nderung betrifft bereits trainierte Planposition; bitte im Audit prÃ¼fen.');
        return;
      }
      if(week<=10||props.getProperty(originalSyncReadyKeyV715_(week))==='true'){
        const records=trainerBacksyncReadWeekV714_(target,current,week);
        props.setProperty(originalSyncSourceKeyV715_(week),originalSyncPlanHashV715_(current,week));
        props.setProperty(originalSyncTrainerKeyV715_(week),originalSyncTrainerHashV715_(records));
        props.deleteProperty('SYNC_V715_CONFLICT_'+week);
      }
    });
    const applied = allChanges.filter(function(change) { return change.action !== 'BLOCKED'; }).length;
    if (applied) markReportsDirtyV54_(true);
    const result = { date: new Date().toISOString(), mode: automatic ? 'event' : 'manual', weeks: uniqueWeeks, applied: applied,
      blocked: allChanges.filter(function(change) { return change.action === 'BLOCKED'; }).length,
      added: allChanges.filter(function(change) { return change.action === 'ADDED'; }).length,
      deactivated: allChanges.filter(function(change) { return change.action === 'DEACTIVATED'; }).length,
      warnings: allWarnings.slice(0, 50), warningCount: allWarnings.length };
    props.setProperty(TRAINER_BACKSYNC_V714.lastResult, JSON.stringify(result));
    return result;
  } finally { releaseMaintenanceLeaseV718_(lease); }
}

function trainerBacksyncParseWeeksV714_(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const match = raw.match(/^(\d+)\s*(?:-|bis)\s*(\d+)$/i);
  if (match) {
    const first = Number(match[1]), last = Number(match[2]);
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last - first + 1 > TRAINER_BACKSYNC_V714.maxWeeksPerRun) throw new Error('UngÃ¼ltiger Wochenbereich.');
    const values = []; for (let week = first; week <= last; week++) values.push(week); return values;
  }
  const values = raw.split(/[;,\s]+/).map(Number).filter(function(week) { return Number.isInteger(week) && week > 0; });
  return [...new Set(values)].sort(function(a, b) { return a - b; });
}

function TRAINER_PLAN_BACKSYNC_NOW_V714() {
  const dirty = trainerBacksyncReadDirtyWeeksV714_();
  let weeks = dirty;
  if (!weeks.length) {
    const ui = SpreadsheetApp.getUi();
    const answer = ui.prompt('TrainerÃ¤nderungen einlesen', 'Woche oder Bereich eingeben, z. B. 11 oder 11-12. Dieser MenÃ¼punkt liest nur Planfelder. FÃ¼r TrainingssÃ¤tze den MenÃ¼punkt Trainer-Istwerte verwenden.', ui.ButtonSet.OK_CANCEL);
    if (answer.getSelectedButton() !== ui.Button.OK) return { status: 'CANCELLED' };
    weeks = trainerBacksyncParseWeeksV714_(answer.getResponseText());
  }
  if (!weeks.length) throw new Error('Keine gÃ¼ltige Woche angegeben.');
  const marker = PropertiesService.getScriptProperties().getProperty(TRAINER_BACKSYNC_V714.dirtyWeeks);
  const result = trainerBacksyncExecuteV714_(weeks, false);
  if (marker && PropertiesService.getScriptProperties().getProperty(TRAINER_BACKSYNC_V714.dirtyWeeks) === marker) PropertiesService.getScriptProperties().deleteProperty(TRAINER_BACKSYNC_V714.dirtyWeeks);
  if (result.applied) scheduleOneShotUpdateV713_();
  Logger.log(JSON.stringify(result));
  return result;
}

function ENABLE_TRAINER_BACKSYNC_V714() {
  requireMenuContextV7201_();
  const props = PropertiesService.getScriptProperties();
  props.setProperty(TRAINER_BACKSYNC_V714.enabled, 'true');
  if (props.getProperty(EVENT_SYNC_V713.enabled) !== 'true') props.setProperty(EVENT_SYNC_V713.enabled, 'true');
  const trigger = trainerBacksyncEnsureTriggerV714_();
  const result = { status: 'ACTIVATED', trigger: trigger, rule: 'Ãnderungen gelten fÃ¼r die im Trainerblatt bearbeitete Woche. Bereits trainierte Planpositionen werden nicht Ã¼berschrieben.' };
  Logger.log(JSON.stringify(result)); return result;
}

function CHECK_TRAINER_BACKSYNC_V714() {
  const props = PropertiesService.getScriptProperties();
  const result = {
    enabled: props.getProperty(TRAINER_BACKSYNC_V714.enabled) === 'true',
    targetId: props.getProperty(ORIGINAL_SYNC_V77.PROP) || '',
    editTriggers: trainerBacksyncTriggersV714_().length,
    pendingWeeks: trainerBacksyncReadDirtyWeeksV714_(),
    lastResult: props.getProperty(TRAINER_BACKSYNC_V714.lastResult) || ''
  };
  Logger.log(JSON.stringify(result)); return result;
}


// =================== EventSync.gs ===================
/** Event-driven data propagation. No recurring polling triggers.
 * The one-shot trigger exists ONLY after a successful write or manual Sheet edit.
 * All source changes remain durable even when coach-file sync fails.
 */
const EVENT_SYNC_V713 = Object.freeze({
  worker:'PROCESS_CHANGE_EVENTS_V713',edit:'HANDLE_DATA_CHANGE_V713',
  enabled:'V713_EVENT_ENABLED',syncDirty:'V713_SYNC_DIRTY',
  error:'V713_LAST_ERROR',retry:'V713_RETRY_COUNT'
});

function eventUpdateTriggersV713_(name){
  return ScriptApp.getProjectTriggers().filter(function(t){return t.getHandlerFunction()===name;});
}

/** Enqueue exactly one near-term run (not an hourly or 15-minute repeating task). */
function scheduleOneShotUpdateV713_(delayMs){
  if(PropertiesService.getScriptProperties().getProperty(EVENT_SYNC_V713.enabled)!=='true')return {scheduled:false,reason:'DISABLED'};
  const existing=eventUpdateTriggersV713_(EVENT_SYNC_V713.worker);
  if(existing.length){
    existing.slice(1).forEach(function(t){ScriptApp.deleteTrigger(t);});
    return {scheduled:false,reason:'ALREADY_QUEUED'};
  }
  ScriptApp.newTrigger(EVENT_SYNC_V713.worker).timeBased().after(Math.max(1000,Math.min(10*60*1000,Number(delayMs)||1000))).create();
  return {scheduled:true};
}

/** Installable onEdit: manual edits in Sheets; programmatic edits use markReportsDirtyV54_ directly. */
function HANDLE_DATA_CHANGE_V713(e){
  if(!e||!e.range)return;
  const sh=e.range.getSheet(),name=sh.getName();
  const watched=['Trainingsplan_Coach','Zielvorgaben','Trainingssaetze','Trainingssessions','Tagesdaten','Trainingsfeedback'];
  if(watched.indexOf(name)<0||e.range.getLastRow()===1)return;
  if(name!=='Trainingsplan_Coach'){markReportsDirtyV54_();return;}
  const cols=headerMapV5_(headersV5_(sh));
  const first=e.range.getColumn(),last=e.range.getLastColumn();
  if(cols.Wdh_SOLL!==undefined&&cols.Wdh_SOLL+1>=first&&cols.Wdh_SOLL+1<=last){
    repsTextRepairSourceV717_(e.source,e.range.getRow(),e.range.getLastRow());
  }
  const affected=[cols.Einheit,cols.Aktiv].some(function(index){return index!==undefined&&index+1>=first&&index+1<=last;});
  markReportsDirtyV54_();
  if(affected)syncFormUnitChoicesSafeV712_();
}

/** Interne Aktivierung (auch vom Setup genutzt). Stops outdated recurring triggers and
 * subscribes to manual edits. Does not touch data. */
function enableEventUpdatesV713_(){
  const ss=installedSpreadsheetV5_(),p=PropertiesService.getScriptProperties();
  const obsolete=['PROCESS_PENDING_REPORTS_V54','SYNC_ORIGINAL_SCHEDULED_V77','HANDLE_PLAN_FORM_EDIT_V712','V719_ON_TRAINER_EDIT'];
  let removed=0;
  const edits=eventUpdateTriggersV713_(EVENT_SYNC_V713.edit);
  if(!edits.length)ScriptApp.newTrigger(EVENT_SYNC_V713.edit).forSpreadsheet(ss).onEdit().create();
  edits.slice(1).forEach(function(t){ScriptApp.deleteTrigger(t);removed++;});
  ScriptApp.getProjectTriggers().forEach(function(t){
    if(obsolete.indexOf(t.getHandlerFunction())>=0){ScriptApp.deleteTrigger(t);removed++;}
  });
  p.setProperty(EVENT_SYNC_V713.enabled,'true');
  p.setProperty(TRAINER_BACKSYNC_V714.enabled,'true');
  p.setProperty('V5_VERSION',V5.VERSION);
  setConfigV5_(ss,'Version',V5.VERSION);
  let trainerTrigger={installed:false,reason:'NOT_CONNECTED'};
  if(p.getProperty(ORIGINAL_SYNC_V77.PROP))trainerTrigger=trainerBacksyncEnsureTriggerV714_();
  if(p.getProperty('V54_DIRTY_AT')||p.getProperty(EVENT_SYNC_V713.syncDirty)||p.getProperty(TRAINER_BACKSYNC_V714.dirtyWeeks)||p.getProperty(TRAINER_ACTUAL_V719.dirty))scheduleOneShotUpdateV713_();
  const result={status:'ACTIVATED',removedOldTriggers:removed,editTrigger:1,trainerFileEditTrigger:trainerTrigger,
    automaticUpdate:'on every save or eligible manual edit in source or trainer file',
    forms:'existing daily/feedback submit triggers remain unchanged',
    info:'One-shot background run; not a repeating timer'};
  Logger.log(JSON.stringify(result));return result;
}

/** Menueeintrag (nur aus dem Tabellenmenue ausfuehrbar). */
function ENABLE_EVENT_UPDATES_V713(){requireMenuContextV7201_();return enableEventUpdatesV713_();}

function PROCESS_CHANGE_EVENTS_V713(){
  eventUpdateTriggersV713_(EVENT_SYNC_V713.worker).forEach(function(t){ScriptApp.deleteTrigger(t);});
  const p=PropertiesService.getScriptProperties();
  const out={mode:'event',trainerPlan:'SKIPPED',trainerActual:'SKIPPED',sync:'SKIPPED',reports:'SKIPPED',errors:[]};

  const trainerMark=p.getProperty(TRAINER_BACKSYNC_V714.dirtyWeeks);
  if(trainerMark){
    try{
      const weeks=trainerBacksyncReadDirtyWeeksV714_();
      const result=trainerBacksyncExecuteV714_(weeks,true);
      if(result.status==='SKIPPED'&&result.reason!=='NO_WEEKS')throw new Error('TrainerÃ¤nderungen noch nicht verarbeitet: '+result.reason);
      out.trainerPlan=result.status==='SKIPPED'?result.reason:'OK';
      if(p.getProperty(TRAINER_BACKSYNC_V714.dirtyWeeks)===trainerMark)p.deleteProperty(TRAINER_BACKSYNC_V714.dirtyWeeks);
    }catch(error){out.trainerPlan='ERROR';out.errors.push('Trainerplan: '+String(error&&error.message||error));}
  }

  const actualMark=p.getProperty(TRAINER_ACTUAL_V719.dirty);
  if(actualMark){
    if(out.trainerPlan==='ERROR'){
      out.trainerActual='DEFERRED_TRAINER_PLAN_ERROR';
    }else{
      try{
        const actualWeeks=trainerActualReadDirtyV719_();
        const imported=trainerActualApplyV719_(actualWeeks,true);
        out.trainerActual=imported.status==='SKIPPED'?imported.reason:'OK';
        out.trainerActualResult=imported;
        if(p.getProperty(TRAINER_ACTUAL_V719.dirty)===actualMark)p.deleteProperty(TRAINER_ACTUAL_V719.dirty);
      }catch(error){out.trainerActual='ERROR';out.errors.push('Trainer-Istwerte: '+String(error&&error.message||error));}
    }
  }
  const syncMark=p.getProperty(EVENT_SYNC_V713.syncDirty);
  const trainerFailed=(trainerMark&&out.trainerPlan==='ERROR')||
    (actualMark&&(out.trainerActual==='ERROR'||out.trainerActual==='DEFERRED_TRAINER_PLAN_ERROR'));
  if(syncMark&&trainerFailed){
    out.sync='DEFERRED_TRAINER_BACKSYNC_ERROR';
  }else if(syncMark){
    const connected=!!p.getProperty(ORIGINAL_SYNC_V77.PROP);
    const activated=p.getProperty('SYNC_V79_ACTIVATED')==='true';
    if(connected&&activated){
      try{
        const result=originalSyncExecuteV77_(true,false);
        if(result&&result.skipped)throw new Error('Trainerdatei ist belegt: '+String(result.reason||'LOCKED'));
        if(result&&result.ok===false)throw new Error('Trainerdatei benÃ¶tigt manuelle PrÃ¼fung: Wochen '+(result.details&&result.details.blockedWeeks||[]).join(', '));
        out.sync='OK';
        if(p.getProperty(EVENT_SYNC_V713.syncDirty)===syncMark)p.deleteProperty(EVENT_SYNC_V713.syncDirty);
      }catch(error){out.sync='ERROR';out.errors.push('Trainerdatei: '+String(error&&error.message||error));}
    }else{
      out.sync=connected?'MANUAL_ACTIVATION_REQUIRED':'NOT_CONNECTED';
    }
  }
  if(p.getProperty('V54_DIRTY_AT')){
    try{
      const r=PROCESS_PENDING_REPORTS_V54();
      if(r&&r.status==='SKIPPED'&&r.reason!=='NO_NEW_DATA')throw new Error(r.reason||'LOCKED');
      out.reports=r.status;
      if(r.status==='REFRESHED')p.setProperty('V720_HISTORY_REFRESH_LAST',JSON.stringify({ok:true,at:new Date().toISOString(),mode:'event'}));
    }catch(error){
      p.setProperty('V720_HISTORY_REFRESH_LAST',JSON.stringify({ok:false,at:new Date().toISOString(),mode:'event',error:String(error&&error.message||error)}));
      out.reports='ERROR';out.errors.push('Berichte: '+String(error&&error.message||error));
    }
  }
  if(out.errors.length){
    p.setProperty(EVENT_SYNC_V713.error,JSON.stringify({at:new Date().toISOString(),errors:out.errors}));
    const retries=Number(p.getProperty(EVENT_SYNC_V713.retry)||0)+1;
    p.setProperty(EVENT_SYNC_V713.retry,String(retries));
    if(retries<=12)scheduleOneShotUpdateV713_(Math.min(10*60*1000,60*1000*Math.pow(2,retries-1)));
  }else{
    p.deleteProperty(EVENT_SYNC_V713.error);p.deleteProperty(EVENT_SYNC_V713.retry);
    const awaiting=p.getProperty('V54_DIRTY_AT')||p.getProperty(TRAINER_BACKSYNC_V714.dirtyWeeks)||p.getProperty(TRAINER_ACTUAL_V719.dirty)||(
      p.getProperty(EVENT_SYNC_V713.syncDirty)&&p.getProperty(ORIGINAL_SYNC_V77.PROP)&&p.getProperty('SYNC_V79_ACTIVATED')==='true');
    if(awaiting)scheduleOneShotUpdateV713_();
  }
  Logger.log(JSON.stringify(out));return out;
}

function CHECK_EVENT_UPDATES_V713(){
  const p=PropertiesService.getScriptProperties();
  const result={
    enabled:p.getProperty(EVENT_SYNC_V713.enabled)==='true',
    editTriggers:eventUpdateTriggersV713_(EVENT_SYNC_V713.edit).length,
    trainerFileEditTriggers:trainerBacksyncTriggersV714_().length,
    queuedRuns:eventUpdateTriggersV713_(EVENT_SYNC_V713.worker).length,
    hourlySyncTriggers:eventUpdateTriggersV713_('SYNC_ORIGINAL_SCHEDULED_V77').length,
    periodicReportTriggers:eventUpdateTriggersV713_('PROCESS_PENDING_REPORTS_V54').length,
    pendingReport:!!p.getProperty('V54_DIRTY_AT'),pendingOriginal:!!p.getProperty(EVENT_SYNC_V713.syncDirty),
    pendingTrainerWeeks:trainerBacksyncReadDirtyWeeksV714_(),
    pendingTrainerActualWeeks:trainerActualReadDirtyV719_(),trainerActualConflicts:trainerActualConflictMapV719_(),
    lastTrainerActual: p.getProperty(TRAINER_ACTUAL_V719.last)||'',
    lastError:p.getProperty(EVENT_SYNC_V713.error)||'',
    lastTrainerBacksync:p.getProperty(TRAINER_BACKSYNC_V714.lastResult)||'',
    lastOriginalSync:p.getProperty('SYNC_ORIGINAL_V79_LAST')||'',
    lastReportRefresh:p.getProperty('V54_LAST_REFRESH')||''
  };
  Logger.log(JSON.stringify(result));return result;
}



// =================== RepetitionsText.gs ===================
/** v7.17: Keep REPETITION TARGETS as plain text everywhere.
 * A value such as 6-10 must NEVER become a Google Sheets date.
 * Recorded sets remain numeric.
 */
const REP_TEXT_V717 = Object.freeze({
  fmt:'@', markerSource:'REPS_V717_SOURCE_',markerTrainer:'REPS_V717_TRAINER_'
});

function repsTextCanonicalV717_(value, timezone, display) {
  if(value===null||value===undefined||value==='')return '';
  const fromDM=function(day,month){
    day=Number(day);month=Number(month);
    return day>0&&day<=31&&month>0&&month<=12?
      String(Math.min(day,month))+'-'+String(Math.max(day,month)):null;
  };
  if(value instanceof Date){
    if(isNaN(value.getTime()))throw new Error('UngÃ¼ltiges Datum in Wiederholungsziel.');
    const shown=String(display||'').trim().match(/^(\d{1,2})\s*[-./]\s*(\d{1,2})$/);
    if(shown){const v=fromDM(shown[1],shown[2]);if(v)return v;}
    const day=Utilities.formatDate(value,timezone||V5.TZ,'d');
    const month=Utilities.formatDate(value,timezone||V5.TZ,'M');
    return fromDM(day,month);
  }
  if(typeof value==='number')return Number.isFinite(value)?String(value):'';
  const text=String(value).trim();
  if(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/i.test(text)){
    const instant=new Date(text);
    if(!isNaN(instant.getTime()))return repsTextCanonicalV717_(instant,timezone,'');
  }
  const dateOnly=text.match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if(dateOnly){const converted=fromDM(dateOnly[3],dateOnly[2]);if(converted)return converted;}
  return text;
}

function repsTextNeedsRewriteV717_(raw) {
  if(raw instanceof Date)return true;
  if(typeof raw==='number')return true;
  if(typeof raw!=='string')return false;
  return /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?)?$/.test(raw.trim());
}

function repsTextRepairSourceV717_(source, rowFirst, rowLast, dryRun) {
  const sh=requireSheetV5_(source,'Trainingsplan_Coach'), map=headerMapV5_(headersV5_(sh));
  if(map.Wdh_SOLL===undefined)throw new Error('Spalte Wdh_SOLL fehlt im Trainingsplan_Coach.');
  const last=sh.getLastRow(),col=map.Wdh_SOLL+1;
  if(last<2){
    if(!dryRun&&sh.getMaxRows()>1)sh.getRange(2,col,sh.getMaxRows()-1,1).setNumberFormat(REP_TEXT_V717.fmt);
    return {sheet:sh.getName(),checked:0,converted:0,formatted:0};
  }
  const start=Math.max(2,Number(rowFirst)||2),end=Math.min(last,Number(rowLast)||last);
  if(start>end)return {sheet:sh.getName(),checked:0,converted:0,formatted:0};
  const range=sh.getRange(start,col,end-start+1,1);
  const values=range.getValues(),formulas=range.getFormulas(),ops=new Map();
  let checked=0;
  for(let i=0;i<values.length;i++){
    if(formulas[i][0])continue;
    checked++;
    const val=values[i][0];
    if(!repsTextNeedsRewriteV717_(val))continue;
    const text=repsTextCanonicalV717_(val,source.getSpreadsheetTimeZone());
    if(text==='')continue;
    originalSyncSetV79_(ops,sh,start+i,col,text);
  }
  if(!dryRun){
    if(rowFirst===undefined&&rowLast===undefined&&sh.getMaxRows()>last){
      sh.getRange(2,col,sh.getMaxRows()-1,1).setNumberFormat(REP_TEXT_V717.fmt);
    }else range.setNumberFormat(REP_TEXT_V717.fmt);
    originalSyncBatchWriteV79_(source,ops,'RAW');
  }
  return {sheet:sh.getName(),checked:checked,converted:ops.size,formatted:dryRun?0:values.length};
}

function repsTextRepairTrainerSheetV717_(target, sheet, firstWeek, lastWeek, dryRun) {
  const tz=target.getSpreadsheetTimeZone(),ops=new Map(),ranges=[];
  const firstBlock=sheet.getName().match(/^Trainingsplan Woche\s+(\d+)-/);
  const first=firstBlock?Number(firstBlock[1]):1;
  const desiredFirst=firstWeek===undefined?first:Number(firstWeek);
  const desiredLast=lastWeek===undefined?first+9:Number(lastWeek);
  let checked=0;
  for(let index=0;index<10;index++){
    const week=first+index;
    if(week<desiredFirst||week>desiredLast)continue;
    const col=26+index*ORIGINAL_SYNC_V77.WEEK_STRIDE;
    for(const start of ORIGINAL_SYNC_V77.STARTS){
      const firstCell=sheet.getRange(start,col,26,1);
      const values=firstCell.getValues(),displays=firstCell.getDisplayValues(),formulas=firstCell.getFormulas();
      for(let pos=0;pos<13;pos++){
        const i=pos*2,row=start+i;
        if(formulas[i][0])continue;
        checked++;
        const val=values[i][0];
        if(!repsTextNeedsRewriteV717_(val))continue;
        const text=repsTextCanonicalV717_(val,tz,displays[i][0]);
        if(text==='')continue;
        originalSyncSetV79_(ops,sheet,row,col,text);
      }
      ranges.push(sheet.getRange(start,col,26,4).getA1Notation());
    }
  }
  if(!dryRun){
    if(ranges.length)sheet.getRangeList(ranges).setNumberFormat(REP_TEXT_V717.fmt);
    originalSyncBatchWriteV79_(target,ops,'RAW');
  }
  return {sheet:sheet.getName(),weeks:desiredFirst+'-'+desiredLast,
    anchorsChecked:checked,converted:ops.size,formattedRanges:dryRun?0:ranges.length};
}

function repsTextEnsureSourceOnceV717_(source){
  const p=PropertiesService.getScriptProperties();
  const key=REP_TEXT_V717.markerSource+source.getId();
  if(p.getProperty(key)==='true')return null;
  const result=repsTextRepairSourceV717_(source);
  p.setProperty(key,'true');return result;
}
function repsTextEnsureTrainerOnceV717_(target,sheet){
  const p=PropertiesService.getScriptProperties();
  const key=REP_TEXT_V717.markerTrainer+target.getId()+'_'+sheet.getSheetId();
  if(p.getProperty(key)==='true')return null;
  const result=repsTextRepairTrainerSheetV717_(target,sheet);
  p.setProperty(key,'true');return result;
}

/** Manual audit AND repair: both currently connected Google Sheets documents.
 * Nur aus dem Tabellenmenue ausfuehrbar (V7.20.1). */
function REPARIERE_WIEDERHOLUNGEN_TEXT_V717(){
  requireMenuContextV7201_();
  const p=PropertiesService.getScriptProperties();
  const source=installedSpreadsheetV5_();
  const report={source:repsTextRepairSourceV717_(source),trainer:[],warnings:[]};
  p.setProperty(REP_TEXT_V717.markerSource+source.getId(),'true');
  const targetId=p.getProperty(ORIGINAL_SYNC_V77.PROP);
  if(!targetId){
    report.warnings.push('Trainerdatei nicht verbunden; nur Trainingsplan_Coach korrigiert.');
  }else{
    const target=SpreadsheetApp.openById(targetId);
    const sheets=target.getSheets().filter(function(sh){
      return sh.getName().indexOf(ORIGINAL_SYNC_V77.BASE)===0||
        /^Trainingsplan Woche\s+\d+-\d+$/.test(sh.getName());
    });
    sheets.forEach(function(sh){
      report.trainer.push(repsTextRepairTrainerSheetV717_(target,sh));
      p.setProperty(REP_TEXT_V717.markerTrainer+target.getId()+'_'+sh.getSheetId(),'true');
    });
  }
  Logger.log(JSON.stringify(report));return report;
}


// =================== TrainerActualBacksync V7.19 ===================
/**
 * Trainerdatei -> Trainingssaetze (IST-Werte), ohne Layoutaenderung beim Trainer.
 * Die einzige Triggerquelle ist der bestehende HANDLE_TRAINER_PLAN_EDIT_V714.
 * Die Zuordnung ist Woche + Einheit + Position + Planposition_ID + Satznummer.
 * Konflikte werden nicht ueberschrieben und bleiben im sichtbaren Pruefblatt.
 */
const TRAINER_ACTUAL_V719=Object.freeze({
  dirty:'V719_TRAINER_ACTUAL_DIRTY', conflicts:'V719_TRAINER_ACTUAL_CONFLICTS',
  baseline:'V719_TRAINER_ACTUAL_HASH_', last:'V719_TRAINER_ACTUAL_LAST',
  reviewSheet:'Trainer_Istwerte_Abgleich', source:'TRAINER_V719',
  reviewHeaders:['Quellschluessel','Geprueft_am','Woche','Einheit','Position','Uebung','Satz_Nr',
    'Gewicht_Trainer_kg','Wdh_Trainer','Status','Grund','Trainerblatt','Trainer_Zeile']
});

function trainerActualReadDirtyV719_(){
  const v=PropertiesService.getScriptProperties().getProperty(TRAINER_ACTUAL_V719.dirty);
  if(!v)return [];
  try{
    const parsed=JSON.parse(v),a=Array.isArray(parsed)?parsed:parsed.weeks;
    return Array.isArray(a)?a.map(Number).filter(w=>Number.isInteger(w)&&w>0):[];
  }catch(e){return [];}
}
function trainerActualStoreDirtyV719_(weeks){
  return withPropsLockV7201_(function(){
    const p=PropertiesService.getScriptProperties();
    const combined=[...new Set(trainerActualReadDirtyV719_().concat((weeks||[]).map(Number)))].filter(w=>Number.isInteger(w)&&w>0).sort((a,b)=>a-b);
    if(combined.length)p.setProperty(TRAINER_ACTUAL_V719.dirty,JSON.stringify({weeks:combined,nonce:Utilities.getUuid()}));
    return combined;
  });
}
function trainerActualConflictMapV719_(){
  try{return JSON.parse(PropertiesService.getScriptProperties().getProperty(TRAINER_ACTUAL_V719.conflicts)||'{}');}
  catch(e){return {};}
}
function trainerActualBlockedWeeksV719_(){
  return [...new Set(trainerActualReadDirtyV719_().concat(Object.keys(trainerActualConflictMapV719_()).map(Number)))].filter(w=>Number.isInteger(w)&&w>0);
}
/** Uses the actual layout of ORIGINAL_SYNC_V77, not a header-based guess. */
function trainerActualWeeksFromEditV719_(target,sheet,range){
  const first=trainerBacksyncBlockFirstWeekV714_(target,sheet);
  if(first===null)return [];
  const minRow=range.getRow(),maxRow=range.getLastRow();
  const inExercise=ORIGINAL_SYNC_V77.STARTS.some(start=>{
    for(let pos=0;pos<13;pos++){
      const r=start+pos*2;if(maxRow>=r&&minRow<=r+1)return true;
    }
    return false;
  });
  if(!inExercise)return [];
  const a=range.getColumn(),b=range.getLastColumn(),weeks=[];
  for(let i=0;i<10;i++){
    const offset=i*ORIGINAL_SYNC_V77.WEEK_STRIDE;
    if((a<=40+offset&&b>=40+offset)||(a<=52+offset&&b>=43+offset))weeks.push(first+i);
  }
  return weeks;
}

function trainerActualValueKeyV719_(weight,reps){
  return JSON.stringify([weight===null?'':Number(weight),Number(reps)]);
}
function trainerActualSameV719_(a,b){
  return trainerActualValueKeyV719_(v5Number_(a.Gewicht_kg),a.Wiederholungen)===
    trainerActualValueKeyV719_(b.weight,b.reps);
}
function trainerActualHexV719_(value){
  const bytes=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,String(value));
  return bytes.map(b=>('0'+(b&255).toString(16)).slice(-2)).join('').slice(0,24);
}
function trainerActualSourcePrefixV719_(trainerId,week,unit,position,setNr,planpositionId){
  return 'TR719-'+trainerActualHexV719_([trainerId,week,unit,position,setNr,planpositionId||''].join('|'))+'-';
}
/** Pure: parse the coach's 2-row weight groups with at most 10 reps per group. */
function trainerActualParsePositionV719_(weightAndReps,expected){
  const sets=[],errors=[];
  if(!Array.isArray(weightAndReps)||weightAndReps.length!==2)return {sets:[],errors:['Unvollstaendige Gewichtsgruppen.']};
  weightAndReps.forEach(function(g,groupIndex){
    const wRaw=g.weight,hasWeight=wRaw!==''&&wRaw!==null&&wRaw!==undefined;
    const weight=hasWeight?originalSyncNumV79_(wRaw):null;
    const values=g.reps||[];let gap=false,started=false;
    if(hasWeight&&(weight===null||weight<0||weight>1000))errors.push('Gewicht in Gruppe '+(groupIndex+1)+' ungueltig.');
    for(let i=0;i<Math.min(10,values.length);i++){
      const x=values[i],filled=x!==''&&x!==null&&x!==undefined;
      if(!filled){gap=true;continue;}
      started=true;
      if(gap){errors.push('Luecke vor WDH S.'+(i+1)+' in Gewichtsgruppe '+(groupIndex+1)+'.');gap=false;}
      const reps=originalSyncNumV79_(x);
      if(reps===null||!Number.isInteger(reps)||reps<1||reps>100){errors.push('Wiederholungen in Gruppe '+(groupIndex+1)+' Satz '+(i+1)+' ungueltig.');continue;}
      sets.push({weight:weight,reps:reps,trainerRow:g.row,group:groupIndex+1,localSet:i+1});
    }
    if(groupIndex===1&&sets.some(s=>s.group===2)&&!sets.some(s=>s.group===1))errors.push('Zweite Gewichtsgruppe ohne erste Gruppe.');
  });
  if(sets.length>20)errors.push('Mehr als 20 Saetze.');
  return {sets:sets.map((s,i)=>Object.assign({},s,{setNr:i+1})),errors:[...new Set(errors)]};
}

/** Read just the slots of the selected week. Names and weights are read-only. */
function trainerActualReadWeekV719_(target,trainer,plans,week){
  const info=trainerBacksyncSheetForWeekV714_(trainer,week);
  if(!info.sheet)throw new Error('Trainerblatt fehlt fuer Woche '+week);
  const off=(week-info.first)*ORIGINAL_SYNC_V77.WEEK_STRIDE;
  const slots=originalSyncUnitSlotsV79_(plans,info.first,info.first+9);
  const entries=plans.filter(p=>Number(p.Woche)===Number(week)&&originalSyncActiveV79_(p.Aktiv));
  const results=[],seen=new Set();
  const firstRow=ORIGINAL_SYNC_V77.STARTS[0],lastRow=ORIGINAL_SYNC_V77.LAST_ROW;
  if(info.sheet.getMaxRows()<lastRow)throw new Error('Trainerblatt hat zu wenige Zeilen fuer Satzwerte: '+info.sheet.getName());
  const range=info.sheet.getRange(firstRow,15+off,lastRow-firstRow+1,38);
  const raw=range.getValues(),shown=range.getDisplayValues();
  entries.forEach(function(p){
    const row=originalSyncPlanRowV79_(p,slots);
    if(row===null){results.push({plan:p,error:'Einheit oder Position nicht im Trainerlayout darstellbar.',sets:[]});return;}
    const key=String(p.Einheit)+'|'+String(p.Position);
    if(seen.has(key)){results.push({plan:p,row:row,error:'Doppelte Planposition.',sets:[]});return;}
    seen.add(key);
    const trainerName=String(shown[row-firstRow][0]||'').trim();
    const matched=trainerBacksyncNameKeyV714_(trainerName)===trainerBacksyncNameKeyV714_(p.Uebung);
    const groups=[row,row+1].map(r=>({row:r,weight:raw[r-firstRow][25],reps:raw[r-firstRow].slice(28,38)}));
    const parsed=trainerActualParsePositionV719_(groups,Number(p.Saetze_SOLL));
    const warnings=parsed.errors.slice();
    if(!matched)warnings.push('Trainer-Uebung "'+trainerName+'" passt nicht zu "'+String(p.Uebung)+'". Plan zuerst abgleichen.');
    results.push({plan:p,row:row,sheet:info.sheet.getName(),trainerName:trainerName,sets:parsed.sets,error:warnings.join(' ')});
  });
  return results;
}
function trainerActualReadHashV719_(entries){
  return trainerActualHexV719_(JSON.stringify(entries.map(e=>[
    String(e.plan.Einheit),Number(e.plan.Position),e.trainerName||'',e.error||'',
    e.sets.map(s=>[s.setNr,s.weight,s.reps])
  ])));
}

function trainerActualReviewSheetV719_(ss){
  let sh=ss.getSheetByName(TRAINER_ACTUAL_V719.reviewSheet);
  if(!sh){
    sh=ss.insertSheet(TRAINER_ACTUAL_V719.reviewSheet);
    sh.getRange(1,1,1,TRAINER_ACTUAL_V719.reviewHeaders.length).setValues([TRAINER_ACTUAL_V719.reviewHeaders]);
    sh.getRange(1,1,1,TRAINER_ACTUAL_V719.reviewHeaders.length).setBackground('#17365d').setFontColor('#ffffff').setFontWeight('bold');
    sh.setFrozenRows(1);sh.setFrozenColumns(5);
  }
  return sh;
}
function trainerActualWriteReviewV719_(ss,items){
  if(!items.length)return;
  const sh=trainerActualReviewSheetV719_(ss),width=TRAINER_ACTUAL_V719.reviewHeaders.length;
  const existing=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,width).getValues():[];
  const index=new Map();existing.forEach((r,i)=>index.set(String(r[0]),i+2));
  const updates=[],add=[];
  items.forEach(function(x){
    const row=[x.ref,new Date(),x.week,x.unit,x.position,safeTextV5_(x.exercise),x.setNr,
      x.weight===null?'':x.weight,x.reps==null?'':x.reps,x.status,safeTextV5_(x.reason||''),safeTextV5_(x.sheet||''),x.row||''];
    const at=index.get(x.ref);
    if(at){updates.push({at:at,row:row});}
    else {index.set(x.ref,sh.getLastRow()+add.length+1);add.push(row);}
  });
  updates.forEach(x=>sh.getRange(x.at,1,1,width).setValues([x.row]));
  if(add.length)sh.getRange(sh.getLastRow()+1,1,add.length,width).setValues(add);
  if(sh.getLastRow()>1)sh.getRange(2,2,sh.getLastRow()-1,1).setNumberFormat('dd.MM.yyyy HH:mm:ss');
}

function trainerActualSourceRowsV719_(all,plan,setNr){
  return all.filter(s=>originalSyncActiveV79_(s.Aktiv)&&Number(s.Woche)===Number(plan.Woche)&&
    String(s.Einheit)===String(plan.Einheit)&&Number(s.Satz_Nr)===setNr&&
    String(s.Uebung_ID)===String(plan.Uebung_ID)&&samePlanPositionV76_(s,plan));
}
/** Pure decision, used by regression tests. */
function trainerActualDecisionV719_(current,newSet,prefix,completed){
  if(current.length>1)return {status:'KONFLIKT',reason:'Mehrere aktive Saetze fuer dieselbe Planposition und Satznummer.'};
  if(!current.length)return completed?{status:'KONFLIKT',reason:'Session abgeschlossen: neuer Satz nur nach manueller Freigabe.'}:{status:'INSERT'};
  const old=current[0],isOurs=String(old.Record_ID||'').startsWith(prefix)&&String(old.Quelle||'')===TRAINER_ACTUAL_V719.source;
  if(trainerActualSameV719_(old,newSet))return {status:'IDENTISCH'};
  if(!isOurs)return {status:'KONFLIKT',reason:'Abweichender Satz bereits im Trainingstagebuch erfasst; nichts ueberschrieben.'};
  if(completed)return {status:'KONFLIKT',reason:'Session bereits abgeschlossen; Trainer-Korrektur bitte manuell freigeben.'};
  return {status:'UPDATE',old:old};
}

function trainerActualApplyV719_(weeks,automatic){
  const p=PropertiesService.getScriptProperties(),targetId=p.getProperty(ORIGINAL_SYNC_V77.PROP);
  if(!targetId)throw new Error('Trainerdatei nicht verbunden.');
  const valid=[...new Set((weeks||[]).map(Number))].filter(w=>Number.isInteger(w)&&w>0).sort((a,b)=>a-b);
  if(!valid.length)return {status:'SKIPPED',reason:'NO_WEEKS'};
  if(valid.length>TRAINER_BACKSYNC_V714.maxWeeksPerRun)throw new Error('Maximal 30 Wochen in einem Durchlauf.');
  const lease=acquireMaintenanceLeaseV718_('TRAINER_ACTUAL_BACKSYNC');
  if(!lease)throw new Error('Synchronisierung ist belegt.');
  let didChange=false;
  try{
    const source=installedSpreadsheetV5_(),trainer=SpreadsheetApp.openById(targetId);
    originalSyncValidateTargetV77_(trainer);
    const plans=originalSyncIndexV79_(requireSheetV5_(source,'Trainingsplan_Coach'));
    const entriesByWeek={};valid.forEach(w=>entriesByWeek[w]=trainerActualReadWeekV719_(source,trainer,plans,w));
    const result=withLockV5_(function(){
      ensureSessionStructureV51_(source);
      const all=originalSyncIndexV79_(requireSheetV5_(source,'Trainingssaetze'));
      const sessions=sessionsV51_(source),newRows=[],toDeactivate=[],checks=[],errors=[];
      const summary={weeks:valid,inserted:0,updated:0,identical:0,conflicts:0,invalid:0};
      const plannedNow=originalSyncIndexV79_(requireSheetV5_(source,'Trainingsplan_Coach'));
      const sessionCache=new Map();
      const stableSession=function(week,unit){
        const key=week+'|'+unit;if(sessionCache.has(key))return sessionCache.get(key);
        const eligible=sessions.filter(s=>Number(s.Woche)===week&&String(s.Einheit)===unit);
        const active=eligible.filter(s=>String(s.Status)==='IN_BEARBEITUNG');
        const complete=eligible.some(s=>String(s.Status)==='ABGESCHLOSSEN');
        const selected={id:active.length?String(active[active.length-1].Session_ID):'',complete:complete};
        sessionCache.set(key,selected);return selected;
      };
      valid.forEach(function(week){
        let weekConflicts=0;
        (entriesByWeek[week]||[]).forEach(function(entry){
          const plan=entry.plan,unit=String(plan.Einheit),pos=Number(plan.Position);
          const currentPlan=plannedNow.filter(x=>Number(x.Woche)===week&&String(x.Einheit)===unit&&Number(x.Position)===pos&&originalSyncActiveV79_(x.Aktiv));
          const planUnchanged=currentPlan.length===1&&String(currentPlan[0].Plan_ID)===String(plan.Plan_ID)&&
            String(currentPlan[0].Planposition_ID||'')===String(plan.Planposition_ID||'')&&
            trainerBacksyncNameKeyV714_(currentPlan[0].Uebung)===trainerBacksyncNameKeyV714_(plan.Uebung);
          const invalid=entry.error||(!planUnchanged?'Trainingsplan wurde waehrend des Imports geaendert.':'');
          if(invalid){
            const ref=trainerActualSourcePrefixV719_(targetId,week,unit,pos,0,plan.Planposition_ID);
            checks.push({ref:ref,week:week,unit:unit,position:pos,exercise:String(plan.Uebung),setNr:0,weight:null,reps:null,status:'KONFLIKT',reason:invalid,sheet:entry.sheet||'',row:entry.row||''});
            summary.invalid++;weekConflicts++;return;
          }
          const session=stableSession(week,unit);
          entry.sets.forEach(function(item){
            const ref=trainerActualSourcePrefixV719_(targetId,week,unit,pos,item.setNr,plan.Planposition_ID);
            const row={ref:ref,week:week,unit:unit,position:pos,exercise:String(plan.Uebung),setNr:item.setNr,weight:item.weight,
              reps:item.reps,sheet:entry.sheet,row:item.trainerRow};
            const current=trainerActualSourceRowsV719_(all,plan,item.setNr);
            const decision=trainerActualDecisionV719_(current,item,ref,session.complete);
            if(decision.status==='KONFLIKT'){
              row.status='KONFLIKT';row.reason=decision.reason;summary.conflicts++;weekConflicts++;checks.push(row);return;
            }
            if(decision.status==='IDENTISCH'){
              row.status='IDENTISCH';checks.push(row);summary.identical++;return;
            }
            let sessionId=session.id;
            if(!sessionId){
              sessionId='TR719-'+Utilities.getUuid();
              appendObjectsV5_(source,'Trainingssessions',[{Session_ID:sessionId,Woche:week,Einheit:unit,Beginn:new Date(),Status:'IN_BEARBEITUNG',Aktualisiert:new Date()}]);
              sessions.push({Session_ID:sessionId,Woche:week,Einheit:unit,Status:'IN_BEARBEITUNG'});
              session.id=sessionId;
            }
            const id=ref+Utilities.getUuid();
            const newRow={Record_ID:id,Datum:new Date(),Woche:week,Einheit:unit,Uebung_ID:String(plan.Uebung_ID),
              Uebung:String(plan.Uebung),Muskelgruppe:String(plan.Muskelgruppe||''),Satz_Nr:item.setNr,
              Gewicht_kg:item.weight,Wiederholungen:item.reps,RIR:'',Notiz:'',Quelle:TRAINER_ACTUAL_V719.source,
              Datumstyp:'TATSAECHLICH_ERFASST',Qualitaetsflags:item.weight===null?'GEWICHT_LEER_ODER_KOERPERGEWICHT':'',
              Aktiv:true,Volumen_kg:item.weight===null?'':v5Round_(item.weight*item.reps,2),Position:pos,
              Session_ID:sessionId,Planposition_ID:String(plan.Planposition_ID||'')};
            newRows.push(newRow);all.push(newRow);
            if(decision.status==='UPDATE'){
              const old=decision.old;toDeactivate.push(String(old.Record_ID));old.Aktiv=false;
              row.status='AKTUALISIERT';summary.updated++;
            }else {row.status='UEBERNOMMEN';summary.inserted++;}
            checks.push(row);
          });
          const seenNumbers=new Set(entry.sets.map(s=>s.setNr));
          const removed=all.filter(s=>originalSyncActiveV79_(s.Aktiv)&&Number(s.Woche)===week&&
            String(s.Einheit)===unit&&String(s.Uebung_ID)===String(plan.Uebung_ID)&&
            samePlanPositionV76_(s,plan)&&String(s.Quelle)===TRAINER_ACTUAL_V719.source&&
            !seenNumbers.has(Number(s.Satz_Nr)));
          removed.forEach(function(s){
            const n=Number(s.Satz_Nr),ref=trainerActualSourcePrefixV719_(targetId,week,unit,pos,n,plan.Planposition_ID);
            checks.push({ref:ref,week:week,unit:unit,position:pos,exercise:String(plan.Uebung),
              setNr:n,weight:null,reps:null,status:'KONFLIKT',reason:'Trainer-WDH geleert: kein automatisches Loeschen bereits erfasster Saetze.',
              sheet:entry.sheet,row:entry.row});
            summary.conflicts++;weekConflicts++;
          });
        });
        if(weekConflicts){errors.push({week:week,count:weekConflicts});}
      });
      const setSheet=requireSheetV5_(source,'Trainingssaetze'),heads=headersV5_(setSheet),col=headerMapV5_(heads);
      if(['Record_ID','Aktiv','Qualitaetsflags','Session_ID','Planposition_ID'].some(h=>col[h]===undefined))
        throw new Error('Trainingssaetze: Pflichtspalten fehlen.');
      const prior=setSheet.getLastRow()>1?setSheet.getRange(2,1,setSheet.getLastRow()-1,heads.length).getValues():[];
      const positions=new Map();prior.forEach((r,i)=>positions.set(String(r[col.Record_ID]),i+2));
      if(newRows.length){appendObjectsV5_(source,'Trainingssaetze',newRows);didChange=true;markReportsDirtyV54_(true);}
      toDeactivate.forEach(function(id){
        const at=positions.get(id);if(!at)throw new Error('Satzrevision nicht eindeutig vorhanden: '+id);
        setSheet.getRange(at,col.Aktiv+1).setValue(false);
        const oldFlags=String(prior[at-2][col.Qualitaetsflags]||'');
        setSheet.getRange(at,col.Qualitaetsflags+1).setValue((oldFlags?oldFlags+' | ':'')+'ERSETZT_TRAINER_V719');
      });
      trainerActualWriteReviewV719_(source,checks);
      const conflicts=trainerActualConflictMapV719_();
      valid.forEach(function(week){
        const n=errors.find(e=>e.week===week);
        if(n)conflicts[week]='Offene Satzkonflikte: '+n.count+' (Tab '+TRAINER_ACTUAL_V719.reviewSheet+').';
        else {delete conflicts[week];p.setProperty(TRAINER_ACTUAL_V719.baseline+week,trainerActualReadHashV719_(entriesByWeek[week]));}
      });
      p.setProperty(TRAINER_ACTUAL_V719.conflicts,JSON.stringify(conflicts));
      p.setProperty(TRAINER_ACTUAL_V719.last,JSON.stringify({at:new Date().toISOString(),mode:automatic?'event':'manual',...summary}));
      return summary;
    });
    return result;
  }finally{
    releaseMaintenanceLeaseV718_(lease);
    if(didChange){try{scheduleOneShotUpdateV713_();}catch(e){Logger.log('V719 Synchronisationsplanung: '+String(e));}}
  }
}

function TRAINER_ISTWERTE_JETZT_EINLESEN_V719(){
  const ui=SpreadsheetApp.getUi(),r=ui.prompt('Trainer-Istwerte einlesen','Woche oder Wochenbereich eingeben, z. B. 11 oder 11-12. Vorhandene App-Eintraege werden nicht ueberschrieben.',ui.ButtonSet.OK_CANCEL);
  if(r.getSelectedButton()!==ui.Button.OK)return {status:'CANCELLED'};
  const weeks=trainerBacksyncParseWeeksV714_(r.getResponseText());
  if(!weeks.length)throw new Error('Bitte eine Woche angeben.');
  const marker=PropertiesService.getScriptProperties().getProperty(TRAINER_ACTUAL_V719.dirty);
  const result=trainerActualApplyV719_(weeks,false);
  if(marker&&PropertiesService.getScriptProperties().getProperty(TRAINER_ACTUAL_V719.dirty)===marker){
    const remaining=trainerActualReadDirtyV719_().filter(w=>!weeks.includes(w));
    PropertiesService.getScriptProperties().deleteProperty(TRAINER_ACTUAL_V719.dirty);
    if(remaining.length)trainerActualStoreDirtyV719_(remaining);
  }
  // V7.20: Der manuelle Import aktualisiert auch die materialisierte Historie.
  // Der Import ist an dieser Stelle bereits committed; ein Berichtsfehler darf nicht
  // als fehlgeschlagener Import gemeldet werden.
  const props=PropertiesService.getScriptProperties();
  try{
    const refreshed=REFRESH_REPORTS_NOW_V54();
    if(!refreshed||refreshed.status!=='REFRESHED')throw new Error('Berichte nicht aktualisiert: '+(refreshed&&refreshed.reason||'unbekannter Status'));
    result.historyRefresh='REFRESHED';
    const historySheet=installedSpreadsheetV5_().getSheetByName('Trainingshistorie');
    result.historyRows=historySheet?Math.max(0,historySheet.getLastRow()-1):0;
    props.setProperty('V720_HISTORY_REFRESH_LAST',JSON.stringify({ok:true,at:new Date().toISOString(),week:weeks,rows:result.historyRows}));
    ui.alert('Trainer-Istwerte eingelesen',
      'Neu: '+result.inserted+' | aktualisiert: '+result.updated+' | Konflikte: '+result.conflicts+
      '. Trainingshistorie aktualisiert ('+result.historyRows+' aktive Saetze).',ui.ButtonSet.OK);
  }catch(error){
    const reason=String(error&&error.message||error);
    result.historyRefresh='ERROR';result.historyRefreshError=reason;
    props.setProperty('V720_HISTORY_REFRESH_LAST',JSON.stringify({ok:false,at:new Date().toISOString(),week:weeks,error:reason}));
    Logger.log('V7.20: Istwerte importiert, Historie/Berichte NICHT aktualisiert: '+reason);
    ui.alert('Import verarbeitet, Historie noch nicht aktualisiert',
      'Der Datenimport wurde verarbeitet. Die Historienaktualisierung schlug fehl: '+reason+
      '. Bitte im Trainingstagebuch-Menue "Berichte jetzt aktualisieren" ausfuehren und Konflikte pruefen.',ui.ButtonSet.OK);
  }
  Logger.log(JSON.stringify(result));return result;
}
function CHECK_TRAINER_ISTWERTE_V719(){
  const props=PropertiesService.getScriptProperties();
  const report={trainerFileConnected:!!props.getProperty(ORIGINAL_SYNC_V77.PROP),
    trainerTrigger:trainerBacksyncTriggersV714_().length,pendingWeeks:trainerActualReadDirtyV719_(),
    conflictWeeks:trainerActualConflictMapV719_(),lastResult:props.getProperty(TRAINER_ACTUAL_V719.last)||'',
    reviewSheet:TRAINER_ACTUAL_V719.reviewSheet,historyRefreshLast:props.getProperty('V720_HISTORY_REFRESH_LAST')||''};
  Logger.log(JSON.stringify(report));return report;
}

/** Before writing back into the coach's file, protect manually entered sets.
 * A prior baseline distinguishes a legitimate app update from a changed coach file.
 * On first run, an unverified difference is imported/reviewed first. */
function trainerActualForwardSafeV719_(trainer,sh,plans,sets,week){
  const props=PropertiesService.getScriptProperties();
  if(trainerActualBlockedWeeksV719_().includes(week))return {safe:false,reason:'Offene oder ausstehende Trainer-Istwerte.'};
  const entries=trainerActualReadWeekV719_(null,trainer,plans,week);
  if(entries.some(e=>!!e.error)){
    trainerActualStoreDirtyV719_([week]);
    return {safe:false,reason:'Uebungszuordnung oder Trainer-Istwerte unklar. Zuerst Rueckabgleich.'};
  }
  const old=props.getProperty(TRAINER_ACTUAL_V719.baseline+week),now=trainerActualReadHashV719_(entries);
  if(old){
    if(old!==now){trainerActualStoreDirtyV719_([week]);return {safe:false,reason:'Trainer-Istwerte wurden seit dem letzten Abgleich geaendert.'};}
    return {safe:true};
  }
  for(const entry of entries){
    for(const item of entry.sets){
      const active=trainerActualSourceRowsV719_(sets,entry.plan,item.setNr);
      if(active.length!==1||!trainerActualSameV719_(active[0],item)){
        trainerActualStoreDirtyV719_([week]);
        return {safe:false,reason:'Trainer- und App-Istwerte weichen ohne bestaetigte Referenz ab.'};
      }
    }
  }
  return {safe:true};
}
