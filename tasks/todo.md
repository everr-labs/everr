# Checklist per la verifica email prima del provisioning

Ogni numero indica una modifica verificabile. I percorsi nella checklist sono relativi alla radice del repository.

### 1. Impedire la creazione di un'organizzazione prima della verifica

Dipendenze nessuna. Ambito medio. File principali `packages/app/src/identity/module.ts`, `packages/cloud/src/app/composition/identity.ts`, `packages/cloud/src/auto-org.server.ts` e i relativi test di onboarding e provisioning.

- [x] Nel flusso automatico, un account in attesa termina senza creare risorse. Nel comando esplicito, l'hook comune verifica l'utente corrente nel database e restituisce un errore riconoscibile prima della scrittura.
- [x] Una chiamata server con il solo ID utente e una richiesta con una sessione emessa prima del rilascio lasciano a zero org, membership, righe billing e job ClickHouse per il nuovo workspace.
- [x] Verificare che due accessi concorrenti di un utente verificato producano una sola org. Un invito pendente porta all'org destinataria. Eseguire `pnpm --filter @everr/app-cloud exec vp test run src/auto-org.server.test.ts src/organization-provisioning/adapter.server.test.ts`.

### 2. Bloccare un checkout Pro prima che produca effetti

Dipende da 1 per la finalizzazione. Ambito medio. File principali in `packages/cloud/src/billing/`: `checkout.ts`, `subscription.ts`, `store.ts`, `module.test.ts`. Esaminare anche la traduzione degli errori in `organizations/commands.server.ts` per dare all'utente il percorso di verifica.

- [x] Un owner in attesa non apre intenti, clienti, team o checkout. Controllare lo stato prima della prima scrittura e di ogni chiamata a Polar che può creare risorse.
- [x] Per un intento già aperto o pagato al rilascio, ritorno browser e webhook mantengono lo stato recuperabile. Dopo la verifica, la riconsegna o la ripresa finalizza una sola org, senza una seconda vendita.
- [x] Eseguire `pnpm --filter @everr/app-cloud exec vp test run src/billing/module.test.ts`. Verificare conteggi locali e chiamate al gateway sia in caso di rifiuto, sia dopo la ripresa.

### 3. Differire la creazione di contatti Brevo

Indipendente da 1 e 2. Ambito piccolo. File principali `packages/cloud/src/crm/sync.ts` e `packages/cloud/src/crm/sync.integration.test.ts`.

- [x] Con CRM abilitato, l'elaborazione di uno signup non verificato, compresi retry e sincronizzazione completa, produce zero nuovi contatti. Conservare il trattamento dei contatti preesistenti e delle cancellazioni.
- [x] L'evento di verifica o uno signup Google già verificato sincronizza un solo contatto. Una riconsegna non lo duplica. Eseguire `pnpm --filter @everr/app-cloud exec vp test run src/crm/sync.integration.test.ts`.

**Verifica intermedia dopo 1, 2 e 3.** Provare i punti di ingresso server e il worker con lo stesso account in attesa. Il database deve contenere solo lo stato di identità e i relativi eventi tecnici, senza nuovi workspace, job di provisioning o risorse esterne dovuti al test.

### 4. Mostrare l'attesa e permettere il reinvio

Può procedere dopo aver fissato il contratto di signup e login. Ambito medio. File principali sotto `packages/app/src/routes/_welcome/`: i form `_guest/auth/sign-up.tsx` e `_guest/auth/sign-in.tsx`, un componente o una pagina condivisa per la verifica e il relativo test di routing.

- [x] Un signup con token nullo, anche per indirizzo già registrato, mostra la stessa conferma neutra. Il login con password in attesa e il callback Google con `email_not_verified` spiegano come completare la verifica. Gli altri errori mantengono il proprio significato.
- [x] Il reinvio funziona da disconnessi e conserva la destinazione interna validata. Un link scaduto o non valido permette di richiederne uno nuovo. Il link valido torna a signup ordinario, invito o autorizzazione device/MCP secondo l'origine.
- [x] Eseguire `pnpm --filter @everr/app-cloud exec vp test run src/tests/shared/invitation-signup-router.test.tsx` e il nuovo test focalizzato sulla pagina. Coprire un reinvio e un refresh della pagina.

### 5. Attivare l'obbligo in Better Auth

Dipende da 1, 2 e 4. Ambito medio. Punti principali `packages/app/src/composition/identity.ts`, `packages/app/src/identity/module.ts`, `packages/cloud/src/app/composition/identity.ts`, configurazione del provider Google e test di integrazione auth Cloud.

- [x] In Cloud attivare i due controlli Better Auth per password e Google. Conservare invio al signup, reinvio esplicito e accesso automatico dopo la verifica. Provare Google con claim vero, falso e assente e il collegamento a una credenziale locale con indirizzo coincidente ancora in attesa.
- [x] Eseguire una registrazione attraverso l'handler con database di test e mailer di cattura. Verificare token nullo, assenza di cookie di sessione e zero job prima del clic, poi cookie valido, email verificata, org selezionata e un solo job. Ripetere il callback e il login.
- [x] Nel test di integrazione Cloud, usare un account creato prima del rilascio, con email da verificare e una membership esistente. Il login con password deve restituire `403 EMAIL_NOT_VERIFIED` senza emettere una sessione. Dopo il reinvio e il clic, verificare accesso allo stesso workspace, stesso ruolo e zero nuovi job di provisioning. Per la copertura self-hosted eseguire `pnpm --filter @everr/app exec vp test run src/app/tests/installation.test.ts`.

### 6. Verificare la ripresa e il rilascio

Dipende da 1 a 5. Ambito medio. File principali `packages/cloud/src/app/onboarding.ts`, `packages/cloud/src/auto-org.server.ts`, test di routing o provisioning e changeset per il pacchetto rilasciato.

- [x] Provare con un cookie preesistente, anche quando il link riusa la sessione. Prima della verifica una richiesta diretta di creazione viene rifiutata. Dopo il clic l'utente può proseguire una volta sola. Conservare membership, invito, selezione preesistente e destinazione.
- [x] Aggiornare le aspettative dei test che oggi creano una org al signup. Eseguire `pnpm --filter @everr/app --filter @everr/app-cloud typecheck`, poi gli stessi filtri con `test` e `build`. Includere il changeset rivolto agli utenti.
- [x] Prova HTTP sulla build Cloud di produzione, in uno stack locale isolato con Postgres, ClickHouse, Mailpit e worker. Al signup risultavano zero sessioni, organizzazioni, membership, righe billing, job di provisioning e utenti SQL dedicati. Dopo il clic il workspace era pronto con una sola org, membership, riga billing e utenza SQL. Il riuso del link ha conservato i conteggi.
- [x] Sullo stesso stack, il login di un account esistente in attesa ha richiesto la verifica. Dopo il reinvio e il clic, l'utente ha ritrovato il proprio workspace. Un nuovo account invitato ha conservato la destinazione dell'invito senza creare un workspace personale.
- [x] I test di integrazione verificano che Better Auth limiti i reinvii. Una sessione Cloud già aperta deve verificare l'indirizzo prima di consultare pagine e dati privati. Verifica, recupero password e uscita restano accessibili.

La prova manuale nel browser è stata saltata come previsto dal repository perché manca `.auth` nel worktree principale. I test di routing coprono registrazione, login, reinvio e ritorno alla destinazione. I test d'integrazione usano un provider Google simulato e un gateway Polar di test.

**Rilascio in produzione.** Subito prima di abilitare la verifica, eseguire una volta sul PostgreSQL Cloud la query riportata nella descrizione della PR per marcare come verificati gli account già presenti. Verificare il recapito email nell'ambiente di rilascio e il completamento del rollout su tutte le repliche Cloud.
