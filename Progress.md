
po kliknutí na save bookings booking zobrazí cenu, ale neuloží se.
Assistant response
Prověřím odeslání formuláře i serverové ukládání, abych zjistil, proč se zobrazí cena, ale booking zůstane neuložený.
Thinking
Thinking
Thinking
Thinking
Na screenshotu je Booking payment method stále nastavené na „Select a payment method“. Cena se počítá samostatně, ale při uložení server odmítne booking bez zvolené platební metody. Pro Stripe test vyberte Payment link a pak znovu klikněte na Save booking.
Conversation turn complete
User message

dán se editovat tato konkrétní email, šablona? protože ten text je poněkud nesmyslný. mělo by tam být "previous status:" a "new status" nebo previous data - data changed" nebo něco takového, aby z toho bylo opravdu na první pohled jasné, o co jde...
Assistant response
Thinking
Upravím tuto šablonu tak, aby změny byly jasně označené jako předchozí a nové hodnoty. Nejdřív ověřím, kde se text spravuje a jak se do e-mailu předávají data.
Thinking
Šablona je upravitelná v Settings → Messaging → Email → Templates → booking changed. Aktualizuji i výchozí šablonu a zápis změn, aby stávající instalace dostaly čitelnější text, aniž by migrace přepsala vlastní upravené šablony.
Thinking
Ano — tuto šablonu lze upravit v Settings → Messaging → Email → Templates → booking changed.
Upravil jsem výchozí text i změny v e-mailu: každá položka teď jasně uvádí Previous value a New value. Přidal jsem migraci pro stávající instalace; přepíše pouze nezměněnou výchozí šablonu, nikoli vlastní úpravy. npm test i kontrola diffu prošly.
Conversation turn complete
User message

platba testem prošla, takže se zdá být vše v pořádku. ale vůbec se mi nelíbí stránka po platbě - to je tedy opravdu hnusné! musíme to opravit do ridematrix stylu, a měly by tam být pro zákazníka možnosti "návrat do účtu zákazníka" nebo tak něco.
Assistant response
Thinking
Souhlasím — po platbě se teď zobrazuje stránka bez značky i navigace. Prověřím návratový tok a přihlášení zákazníka, abych přidal vhodné tlačítko bez toho, aby se zákazník dostal k cizímu účtu nebo bookingu.
Přidávám značkovanou potvrzovací stránku s jasnými dalšími kroky: návrat do zákaznického účtu nebo na RideMatrix, včetně odpovídající varianty při nedokončené platbě. Teď ověřím obě varianty stránky i sestavení aplikace.
Thinking
Stránku po platbě jsem předělal do stylu RideMatrix: místo holého textu se zobrazí upravená karta s informací o stavu a tlačítky Return to customer account a Return to RideMatrix home. Pokud platba nebyla dokončena, stránka vysvětlí, jak zkusit původní platební odkaz znovu.
Úprava je v /root/RideMatrix-WEB/src/views/pages/payment-return.ejs. Ověřil jsem obě varianty stránky; npm test i npm run build prošly.
Conversation turn complete
User message
další úpravou by měl být přehled bookingů jak v zákaznickém dashboard, tak v administraci bookingů dispečera - navrhuji barevný pruh na levé straně bookingu (před booking ID):
black payment link not sent yet
red payment link sent, not paid
green payment link sent, paid dále navrhuju změnit zobrazení statusu v tom barevném obrazci z oválu na obdélník, aby to vypadalo čistě. nebo možná, že by tento status mohl být zobrazený také jako barevný proužek napravo vedle statusu? taky navrhuju změnit indikaci booking status z "Driver assigned" na "Assigned: Roman P", aby hned bylo vidět, kdo je řidič. obě změny by se měla promítnout skrze celý systém.
Assistant response
Projdu přehledy i další místa, kde se booking status zobrazuje, aby se změna názvu řidiče chovala jednotně. Platební stav označím levým pruhem a stav bookingů převedu z oválného štítku na čistý obdélníkový — pracovní stav v databázi zůstane beze změny.
Přidám jednotné zobrazení stavu řidiče a platebního pruhu přes sdílené helpery, aby zákaznický portál, dispečerský přehled, booking detail i kalendář používaly stejné pravidla. Samotné interní workflow hodnoty jako Driver assigned zůstanou nedotčené.
Hotovo. Přehledy bookingů nyní zobrazují barevný proužek platby (černý: odkaz neodeslán, červený: odeslán a nezaplacen, zelený: zaplacen), obdélníkový status a „Assigned: [jméno řidiče]“, kde je jméno dostupné. Změny jsou zapracované v zákaznickém i dispečerském zobrazení.
Typecheck, build a testy prošly: 652 testů úspěšně, 7 přeskočeno; mezi nimi i prohlížečový test, protože Chromium není dostupné.
Conversation turn complete
User message

další nalezená chyba: payment prošel úspěšně, stripe ho správně katalogizoval a archivoval, ale ridematrix nevidí booking jako uhrazený, pořád indikuje Link-sent. najdi a oprav chybu.
Assistant response
Zkontroluji celý tok od Stripe webhooku až po stav načítaný v seznamu bookingů. Screenshot potvrzuje úspěšnou platbu ve Stripe, ale sám o sobě neukazuje, zda RideMatrix webhook vůbec přijal, zpracoval, nebo zapsal platbu pod jinou rezervaci.
Thinking
Thinking
Thinking
Thinking
Thinking
Thinking
Kódu už je vidět konkrétní slabina: webhook se ukládá jako zpracovaný dřív, než se ověří, že odpovídá bookingu; při dalším doručení se pak event zahodí jako duplicita. Navíc při párování vyžaduje metadata.booking_id, přestože RideMatrix bezpečně ukládá i ID Stripe Checkout Session. Opravím párování přes uložené ID session a zajistím, aby opakované doručení umělo platbu bezpečně dopracovat.
Našel jsem chybu ve webhooku: event se označil za zpracovaný ještě před dokončením párování, takže opakované doručení se zahodilo. Navíc handler vyžadoval metadata.booking_id, ačkoli booking lze spolehlivě spárovat podle uloženého Stripe Checkout Session ID.
Opravil jsem párování podle Session ID a zpracování opakovaných webhooků tak, aby bylo bezpečně idempotentní. Změny jsou zatím v pracovním stromu, ne v nasazené verzi. Protože Stripe mohl původní eventu už vrátit úspěšnou odpověď, po nasazení opravy znovu odešli event checkout.session.completed ve Stripe Workbench; tím by se měl booking RMB-000004 označit jako uhrazený. Oprava je v /root/RideMatrix-WEB/src/services/stripe-bookings.ts.
Typecheck, build a celá sada testů prošly: 653 úspěšných, 0 neúspěšných; 7 bylo přeskočeno.
Conversation turn cancelled
User message
ok, otevři PR na všechny opravy a změny.
Assistant response
Zpracuji PR ze všech aktuálních změn. Nejdřív ověřím větev, rozsah diffu, stav GitHubu a případnou šablonu PR, abych změny otevřel ve správném cíli a podle požadované struktury.
Thinking
Thinking
PR #264 už je sloučen, ale jeho původní větev neobsahuje nový main jako předka. Aby nový PR neobsahoval znovu změny z #264, uložím aktuální opravy do samostatného commitu a přenesu jen ten commit na novou větev založenou na origin/main.
Thinking
Thinking
Větev PR teď vychází přímo z aktuálního main a obsahuje pouze 36 souborů s novými opravami a změnami, bez opakování #264. Testy a build prošly; teď ji publikuji a otevřu PR podle kontroly šablony (v repozitáři žádná není).
Push the clean feature branch and open its pull request
Thinking
Thinking
Conversation turn complete
User message
pokus se znovu otevřít PR, předchozí pokus zkolaboval.
Assistant response
Nejdřív ověřím, zda předchozí pokus PR skutečně vytvořil; pokud ano, znovu ho nezaložím, abych nevytvořil duplicitu.
Verify whether the pull request from the previous attempt exists
Conversation turn complete
User message
co tak dlouho trvá na tom ověření?
Assistant response
Thinking
Omlouvám se — samotný PR se vytvořil hned, ale opakovaně selhal nástroj, který ho měl zobrazit jako kartu. Ověřil jsem přes GitHub CLI, že PR #265 je otevřený: Improve booking payments and status indicators. Nebylo potřeba zakládat další.
Conversation turn complete
User message
PR265 nikde nevidím?
Assistant response
Thinking
Znovu ověřím PR přímo v GitHubu, včetně repozitáře, stavu a větví.
Confirm PR #265 details and visibility in the repository
Thinking
Předchozí pokus o zobrazení selhal. Teď by se měl PR zobrazit výše jako karta; ověřil jsem, že je otevřený proti main.
Conversation turn complete
User message
ano, už jsem ho mergnul. uvidíme, zda se změny správně implementovaly.
Assistant response
Skvělé. Po nasazení zkontroluj booking RMB-000004. Pokud zůstane „Link-sent“, odešli ve Stripe Workbench znovu jeho checkout.session.completed event — předchozí doručení se samo nemusí opakovat. Po úspěšném zpracování by se stav měl změnit na uhrazený a indikátor zezelenat.
Conversation turn cancelled
User message

proužek statusu máme, payment link nemáme, pořád je sent.
Assistant response
Thinking
Thinking
Po nasazení opravy jste ve Stripe Workbench znovu odeslal event `checkout.session.completed` pro tuto platbu, nebo jste zatím pouze mergnul PR?
Ano, znovu jsem odeslal `checkout.session.completed`
Thinking
Thinking
Thinking
Díky, tím odpadá potřeba event znovu posílat. Při správném doručení by měl handler platbu označit jako uhrazenou, takže teď potřebuji rozlišit, zda Stripe event poslal do správného endpointu a jak endpoint odpověděl.
Conversation turn complete
User message

je tam nějaký error:
Assistant response
Thinking
Thinking
Našel jsem příčinu na screenshotu: Stripe nedostává odpověď z webhooku, ale 525 ERR Unreachable při připojení k https://ridematrix.uk/webhooks/stripe. To znamená, že handler zatím vůbec neběží. Ověřím v projektu správný aplikační host, abychom opravili endpoint místo další změny kódu.
Thinking
Našel jsem příčinu: Stripe posílá webhook na https://ridematrix.uk/webhooks/stripe, kde dostává 525 Unreachable — aplikace event vůbec neobdrží. Správný aplikační host je app.ridematrix.uk; potvrzuje to i /root/RideMatrix-WEB/docs/booking-integrations.md.
Ve Stripe Workbench změň endpoint na https://app.ridematrix.uk/webhooks/stripe a znovu odešli checkout.session.completed. Úspěšné doručení by mělo vrátit 2xx a booking se pak označit jako uhrazený. Pokud nové doručení vrátí 400, bude potřeba ověřit webhook signing secret.
Conversation turn complete
User message

ano, teď už to vypadá, že ze stripe jde vše OK
Assistant response
Thinking
Po obnovení seznamu bookingů, změnil se RMB-000004 na uhrazený/zelený, nebo pořád zůstává sent/červený?
Ano, teď je uhrazený a zelený
Thinking
Skvělé — potvrzeno, booking RMB-000004 je nyní uhrazený a indikátor zelený. Příčinou byl webhook endpoint na nesprávné doméně; po opravě Stripe event doručil úspěšně.
Conversation turn complete
User message

ještě mám jednu připomínku: ten barevný proužek indikátoru je příliš úzký, pro osoby se sníženou nebo narušenou schopností rozeznávání barev budou mít problém rozpoznat, zda se jedná o zelenou, hnědou, olivovou... udělej ten proužek silnější.
Assistant response
Thinking
Zesílím platek indikátoru a ověřím všechny jeho varianty i testy, aby změna platila konzistentně v seznamech bookingů.
Thinking
Proužek jsem zesílil na 12 px ve všech seznamech bookingů; předtím měl 4–6 px. Aktualizoval jsem i verzi CSS kvůli cache. Stylingové testy prošly: 4/4. Změna je zatím na větvi feat/wider-booking-payment-rails.
Conversation turn complete
User message
a také mne napadlo, že po úspěšné platbě a změny statusu na paid by do toho emailu s potvrzením o úspěšné platbě mohl systém přiložit jako přílohu PDF daňový doklad?
Assistant response
Thinking
Thinking
Prověřím současnou cestu potvrzovacího e-mailu a PDF generování, abych potvrdil, zda lze doklad připojit bez zásahu do platebního toku.
Thinking
Thinking
Ano, technicky to jde: systém už umí vytvořit PDF potvrzení bookingů a po paid posílá potvrzovací e-mail, ale PDF zatím negeneruje jako daňový doklad ani nepřikládá přílohy. Před implementací je potřeba ujasnit typ dokumentu, protože formální VAT invoice vyžaduje jiné údaje a číslování než běžné potvrzení o platbě.
Jaký PDF dokument má systém přikládat po úspěšné platbě?
Formální daňový doklad / VAT invoice
Thinking
Jaký je VAT status provozovatele, pro kterého má být doklad vystaven?
VAT status musí být nastavitelné pro každého provozovatele
Thinking
Thinking
Má se VAT u faktury počítat z ceny booking, kterou zákazník už zaplatil?
Cena booking je bez VAT; VAT se připočte před platbou
Rozumím — VAT se tedy musí přičíst před vytvořením platebního odkazu, ne pouze dopočítat do PDF. To mění i cenu placenou přes Stripe, takže sazbu je potřeba určit pro kalkulaci i doklad.
Jak se má určovat VAT sazba pro placené bookingy?
Jedna sazba nastavitelná pro každého operátora
Thinking
Jaký formát číslování daňových dokladů chcete?
Samostatná automatická posloupná řada (Recommended)
Thinking
Thinking
Thinking
Na koho má být faktura vystavena a odkud vezmeme její fakturační adresu?
ne, jdeme špatnou cestou. zahoď všechny detaily ohledně dokladu, zadám parametry znovu.
Rozumím. Dosavadní volby k daňovému dokladu beru zpět a nic z nich nebudu implementovat. Počkám na tvoje nové parametry.
Conversation turn complete
User message
takhle by to mělo vypadat:
existuje v UK něco jako zjednodušený daňový doklad, který bych mohl zasílat zákazníkům automaticky po uhrazení zakázky? Ano. Pokud nejsi VAT registered, máš to dokonce mnohem jednodušší.
V UK neexistuje nic jako český "zjednodušený daňový doklad", ale pro tvoje účely úplně stačí automaticky generovaná receipt nebo paid invoice.
Po zaplacení může RideMatrix automaticky poslat:
RideMatrix Receipt
Booking ID: RM-20261103-001 Date: 03/11/2026
Passenger: John Smith
Journey: Bournemouth → Heathrow Terminal 5
Amount Paid: £150.00
Payment Method: Card
Status: PAID
A je hotovo.
Pokud nejsi VAT registered, na účtence prostě neuvádíš VAT, protože ho neúčtuješ.
Pokud bys byl někdy VAT registered, pak:
do £250 můžeš použít simplified VAT invoice, nad £250 musíš vystavit plnou VAT invoice.
Ale vzhledem k tomu, že Heathrow za £150, Gatwick za £170 a většina tvých transferů bude pod £250, ve VAT světě bys stejně většinou spadal do režimu zjednodušené faktury.
Pro RideMatrix bych proto navrhl:
Po zaplacení automaticky vygenerovat PDF Obsah:
tvoje obchodní jméno adresa booking ID datum jméno zákazníka trasa částka způsob úhrady status PAID a dole něco jako:
This receipt confirms payment in full. To většině soukromých zákazníků bohatě stačí.
Assistant response
Thinking
Thinking
Receipt PDF už se generuje z bookingových a provozovatelských údajů a přikládá se pouze k e-mailu payment_paid; ostatní e-maily zůstávají beze změny. Teď ověřím celou testovací sadu a build.
Thinking
Thinking
Thinking
Thinking
Implementováno: e-mail po payment_paid nyní dostane přílohu Receipt-<booking ID>.pdf s obchodním jménem a registrovanou adresou operátora, datem platby, cestujícím, trasou, částkou a stavem PAID, včetně textu „This receipt confirms payment in full.“ Jde o potvrzení o platbě, nikoli VAT invoice; částka se zobrazí bez rozpisu VAT. Způsob platby uvádím jako Online payment (Stripe), protože systém neukládá, zda zákazník použil kartu či jinou platební metodu Stripe.
Testy prošly: 656 úspěšných, 7 přeskočených; build také prošel. Změny včetně zesíleného proužku jsou zatím lokální na větvi feat/wider-booking-payment-rails — PR jsem pro ně ještě neotevřel.
Conversation turn complete
User message
ok, otevři na všechny změny PR ke sloučení.
Assistant response
Thinking
Zkontroluji aktuální diff a šablonu PR, pak všechny změny včetně zesílení proužku zabalím do jednoho PR.
Thinking
Thinking
Větev je založená na aktuálním main a obsahuje jen nové změny: PDF potvrzení po platbě a širší proužek. Publikuji ji a zakládám PR.
Subagent: Display PR cardtask
Conversation turn complete
User message
co se stalo? proč opět není PR vidět?
Assistant response
Search feat/paid-receipts-accessible-indicators
Thinking
Thinking
Thinking
PR je otevřený jako #266 proti main; ověřil jsem stav přes GitHub CLI. Zase selhalo pouze zobrazení karty v chatu, ne vytvoření PR. Přímý odkaz: #266 — Attach paid receipts and improve payment indicators.
Conversation turn complete
User message
ok, zkusím tedy vytvořit další test booking a uvidíme, jak to projde.
Assistant response
Jasně. Jen připomínka: PR #266 je stále otevřený, takže pokud testuješ produkci, PDF účtenka se zatím nepřiloží. Po platbě můžeme ověřit, že se booking přepne na Paid a dorazí potvrzovací e-mail; PDF se projeví až po sloučení a nasazení PR.
Conversation turn complete
User message
už je slopučený.
Assistant response
Thinking
Díky za upřesnění — pak už by se po úspěšné platbě měla přiložit i PDF účtenka. U testu ověříme změnu booking statusu na Paid, potvrzovací e-mail a jeho přílohu.
Conversation turn complete
User message

teda ty dropdowns přes celou šířku viewportu to je opravdu pekjlo. to se to nedá nastavit tak, aby se zobrazovaly jen na polovinu? neba tak nějak?
Assistant response
Thinking
Thinking
Na screenshotu jsou příliš široká hlavně pole „Payer“ a „Booking payment method“. Zúžím je na desktopu přibližně na polovinu a na mobilu je ponechám přes celou šířku.
<system_notification> Agent "Display PR card" (task) has finished processing and is now idle. </system_notification>
Thinking
Upravil jsem oba dropdowny z obrázku — Payer a Booking payment method — na polovinu šířky pole na desktopu. Na mobilu zůstanou přes celou šířku, aby se daly pohodlně ovládat. Změna je zatím pouze v pracovním stromu, není commitnutá ani nasazená.
Conversation turn complete
User message
otevři PR abych to mohl sloučit a nasadit
Assistant response
Založím samostatný PR pro úpravu šířky dropdownů. Nejdřív ověřím větev, stav změn a případnou šablonu PR, aby nový PR nevycházel z už sloučené větve.
Změny jsou nyní na samostatné větvi založené na aktuálním main. Vytvořím PR s ověřením desktopového i mobilního zobrazení.
Hotovo — PR je připravený ke sloučení. Na desktopu jsou dropdowny zúžené na polovinu, na mobilu zůstávají přes celou šířku.
Conversation turn complete
User message

hm, vypadá to, že nefunguje synchronizace bookingů mezi zákaznickými účty a administrací: screen 1 zobnrazuje zákazniků účet,screen 2 administraci a screen 3 archivní (smazané) bookings. z logiky věci by zákazník neměl archovované vidět v základním přehledu, ale pod archived...
Assistant response
Na prvním obrázku jsou v zákaznickém přehledu budoucích jízd i starší bookingy, zatímco administrace je označuje jako archivované. Prověřím, jak zákaznický účet načítá bookingy a jak se filtruje archiv, pak opravím synchronizaci přehledů.
Thinking
Thinking
Thinking
Thinking
Thinking
Příčina je přímo v zákaznickém portálu: jeho SQL dotaz při načítání bookingů ignoruje archived_at, takže archivované jízdy považuje za aktivní. Doplním stav archivace do dat portálu, oddělím archivované bookingy od nadcházejících i minulých a přidám zákazníkovi samostatný přehled „Archived“.
Thinking
Thinking
Oprava už pokrývá oddělené záložky a dashboard. Cílené testy portálu procházejí; databázový integrační test se zde nedá spustit, protože není nastavené testovací TEST_DATABASE_URL. Přesunu změny na čistou větev založenou na aktuálním main a ještě zkontroluji výsledný diff.
Thinking
Thinking
Opravil jsem i detail archivovaného bookingu, aby byl i tam zřetelně označený jako archivovaný a nenabízel žádost o změnu. Změny jsou na samostatné větvi; připravím PR, aby šly sloučit a nasadit.
Thinking
Příčina byla v zákaznickém portálu: při načítání bookingů ignoroval příznak archivace. Archivované jízdy se teď nezobrazují mezi nadcházejícími ani minulými, mají vlastní přehled „Archived“ a jejich detail jasně ukazuje archivovaný stav.
Cílených 9 testů i TypeScript kontrola prošly. Databázový integrační test se nepodařilo spustit, protože není nastavené TEST_DATABASE_URL. PR je otevřený ke sloučení.
Conversation turn complete
User message

ano, změny se provedly, super. dalším vylepšením by mohl být button pro receipt download i v zákaznickém účtu u zaplacených bookings? email se může ztratit, zpozdit, smazat... volba pro přímý download z účtu zákazníka by byla hezká vychytávka...
Assistant response
Thinking
Thinking
Přidám stažení účtenky do detailu i seznamů bookingů, ale pouze pokud má booking stav paid. Endpoint nejdřív ověří přihlášení i vlastnictví bookingu a neuhrazeným nebo cizím bookingům PDF nevydá.
Hotovo i pro archivované, zaplacené bookingy: jejich účtenku lze stáhnout z detailu a přehledu Archived. Nezaplacené bookingy tlačítko nedostanou a samotný endpoint je navíc odmítne; změnu zabalím do PR k nasazení.
vote memory
Přidal jsem stažení PDF účtenky k zaplaceným bookingům v zákaznickém dashboardu, seznamech i detailu — včetně archivovaných. Nezaplacené ani cizí bookingy účtenku nevydají.
13 cílených testů, typecheck i build prošly. Databázový integrační test vyžaduje TEST_DATABASE_URL, který zde není nastavený. PR ke sloučení je zobrazený výše.
Conversation turn complete
User message
proč, když jsem úspěšně nalogovaný do svého zákaznického účtu a chci vytvořit nový booking, musím znova projít přihlášením přes magic link?
Assistant response
Thinking
Prověřím celý tok od odkazu „Create new booking“ přes cílovou route až po ověřování přihlášení. Zvlášť zkontroluju, jestli zákaznický portál a formulář používají stejnou session a doménu.
Thinking
Thinking
Protože odkaz Create new booking vede do veřejného booking flow, který nepoužívá vaše přihlášení. Route /booking vytvoří novou, oddělenou booking session a přesměruje vás na ověření e-mailu přes magic link. Tato část aplikace nekontroluje přihlášenou zákaznickou session, takže vás nerozezná od hosta — nejde tedy o to, že by se vaše přihlášení odhlásilo.
Je to rozdíl mezi dvěma mechanismy: přihlášení do účtu a ověření e-mailu pro veřejný booking formulář. U zákazníka přihlášeného do účtu by formulář měl využít existující session a magic link nevyžadovat; ověřování by zůstalo pro hosty. Odůvodnění je vidět v odkazu v /root/RideMatrix-WEB/src/views/pages/account/customer-dashboard.ejs a v route /booking v /root/RideMatrix-WEB/src/routes/bookings.ts.
Conversation turn complete
User message

v našem interním booking form máme dropdown pro výběr registrovaných zákazníků - super věc,. ale až tam budu mít všech 300 klientů, tak se z toho scroolování asi zblázním. nešlo by to udělat formou search? začnu psát jméno zákazníka a systém mi ho nabídne?
Assistant response
Thinking
Ano — pro 300 zákazníků je vyhledávací pole mnohem praktičtější než dlouhý nativní dropdown. Zkontroluju současné načítání zákaznických kontaktů a synchronizaci polí, abych vyhledávání doplnil bez změny současného chování při výběru zákazníka.
Thinking
V interním booking formuláři je teď vyhledávání zákazníků podle jména, firmy nebo e-mailu, včetně ovládání klávesnicí. Zachoval jsem možnost vytvořit nového zákazníka i synchronizaci údajů; výsledků se zobrazuje nejvýše osm.
npm test prošlo: 656 testů úspěšně, 7 přeskočeno. Typecheck také prošel. PR je otevřený níže.
Conversation turn complete
User message

zkontroluj distribuci emalů, nechodí mi potvrzení new booking k zákazníkovi. přijde jen změna/assignment a payment link, následně potvrzení o platbě.
Assistant response
Thinking
Thinking
Thinking
Thinking
Thinking
Thinking
Na screenshotu chodí změna rezervace i platební odkaz, takže samotné doručování emailů funguje. Prověřím tvorbu rezervace: vypadá to, že potvrzení booking_received se přidává do fronty jen u online rezervací, nikoli u rezervací z interního formuláře.
Thinking
Příčina je potvrzená: potvrzení rezervace se přidávalo do emailové fronty jen při veřejné rezervaci. Opravuji ukládání tak, aby se stejný email zařadil i pro interní rezervaci, pokud má cestující emailovou adresu; jiné typy zpráv tím neměním.
Commit, push, and open the email confirmation fix
Thinking
Příčina potvrzena: potvrzovací email booking_received se zařazoval do fronty jen u online rezervací. Interní formulář ho nezařadil, proto chodily až emaily po přiřazení řidiče a při odeslání platebního odkazu.
Opravil jsem to v /root/RideMatrix-WEB/src/services/new-bookings.ts; potvrzení se nyní zařadí i při vytvoření interní rezervace. Veřejné rezervace zůstávají beze změny. npm test prošlo (656 úspěšných, 7 přeskočeno) a typecheck prošel. Integrační test vyžaduje nenastavené TEST_DATABASE_URL.
PR je otevřený níže.
Conversation turn complete
User message

ok, zkusím tedy vytvořit interní booking a uvidíme.nic méně: jak a kde se dají nastavit různé varianty plateb? chtěl bych přidat variantu "by Card In Vehicle", ale nějak tápu kde se nastavují platby
Assistant response
„Stripe (On/Off)“ pouze zapíná platební bránu; seznam metod v booking formuláři se teď neupravuje v Settings, ale je definovaný v kódu. Mám přidat „By card in vehicle“ jen do interního booking formuláře (doporučeno), nebo i do veřejného formuláře pro zákazníky?
ne, musíme bytvořit samostatnou kategorii v settings, kde bude možnost různé typy plateb zapnout/vypnout.
Thinking
Rozumím — nejde jen o další volbu v booking formuláři, ale o samostatnou správu platebních metod v Settings, kde půjde jednotlivé typy zapínat a vypínat. Provedu změnu tímto směrem a propojím ji s dostupnými metodami v booking formuláři.
Thinking
Thinking
Mají se zapnutí/vypnutí metod projevit jen v interním booking formuláři, nebo také omezit veřejné online bookingy, které teď automaticky používají Stripe Payment link?
Jen interní booking formulář; veřejné bookingy dál používají Payment link (Recommended)
Thinking
Nová kategorie je zapojená pod Settings → Payments → Payment methods. Nastavení bude řídit dostupnost metod pouze pro interní bookingy; veřejné rezervace zůstanou navázané na Payment link. Teď ověřím společně formulář, ukládání konfigurace a zobrazení zvolené metody.
Thinking
Thinking
Kompletní unit/browser testy, typecheck a build prošly. Připravuji změny na samostatný PR; změna platební metody se projeví v interním booking formuláři a v označení této metody v detailu i případné účtence.
Thinking
Thinking
Přidal jsem samostatnou stránku Settings → Payments → Payment methods. Po nasazení tam půjde zapínat a vypínat Invoice, Payment link a By card in vehicle. Změny ovlivní jen interní booking formulář; veřejné rezervace dál používají Stripe Payment link. Nastavení Stripe zůstává oddělené.
Všechny tři metody jsou zpočátku zapnuté, včetně nové metody platby kartou ve vozidle. Testy a build prošly. PR #272
Conversation turn complete
User message

další úprava: je možné, aby se na booking widgetu a public booking form vždy defaultně nastavil aktuální datum a čas "now+12"?
Assistant response
Použiju stejnou minimální online rezervaci jako v Booking Integrations, aby výchozí čas zůstal platný i při případné změně limitu. Datum a čas vybrané zákazníkem ve widgetu zachovám; veřejný formulář doplní now + limit jen tehdy, když ve flow chybí.
Thinking
Thinking
Implementace je na místě: widget dostává londýnské datum/čas z backendu a jeho skript už výchozí hodnotu nepřepisuje. Přidal jsem i fallback pro ověřený veřejný formulář a teď ověřuji testy i oddělení změny od větve PR #272.
Thinking
Thinking
Testy, typecheck a build procházejí (664 testů prošlo, 7 přeskočeno). PR #272 je stále na aktuální větvi, proto přesouvám pouze tuto novou změnu na čistou větev od origin/main, aby se payment-method změny neobjevily znovu v dalším PR.
Hotovo: widget i veřejný booking formulář předvyplní datum a čas na nejbližší pětiminutový interval po minimálním předstihu pro online rezervaci. Výchozí předstih je 12 hodin; zvolený čas z widgetu se při pokračování zachová.
Změna je připravená v otevřeném PR (viz karta). Ověření: 657 testů prošlo, 7 přeskočeno; typecheck i build prošly.
Conversation turn complete
User message

kde v settings najdu kód pro booking widget iframe? a pokud není dostupný v nastaveních, vytvoř pro něj položku v menu (třeba settings - web - booking widget) a otevři k tomu další PR. zároveň s tím navrhni úpravu CSS tak, aby prvky date / time měli stejnou váhu fontu (bold) a aby byli zarovnané
Assistant response
Nejprve ověřím, zda už stránka s iframe kódem existuje, a najdu současnou strukturu Settings i styly widgetu. Pak doplním chybějící položku do menu a sjednotím váhu i zarovnání Date/Time podle screenshotu.
Thinking
Našel jsem widget embed snippet v dokumentaci (/docs/booking-integrations.md), ale ne v aplikaci Settings. Přidám do System Settings sekci Web s novou stránkou pro zkopírování kódu; současně upravím loader, aby iframe používal doménu, ze které se načetl, a srovnám popisky i výšku ovládacích prvků Date/Time.
Thinking
Thinking
Stránka Settings i zabezpečení jsou zapojené; embed kód bere veřejnou adresu z APP_BASE_URL (s bezpečným produkčním výchozím hostem) a iframe loader nyní respektuje hostitele svého skriptu. Spouštím testy, typecheck a build a ověřím i výsledný diff.
Thinking
Kontroly procházejí: 658 testů prošlo, 7 přeskočeno; typecheck a build také. V Settings bude stránka omezena na superuser stejně jako ostatní System Settings. Teď commitnu změny na samostatné větvi z main a otevřu PR.
V Settings embed kód dosud nebyl; našel jsem ho jen v /root/RideMatrix-WEB/docs/booking-integrations.md. Přidal jsem stránku System Settings → Web → Booking widget, kde bude po sloučení kód k vložení na web.
V /root/RideMatrix-WEB/public/css/app.css jsem sjednotil tučné popisky Date/Time a zarovnal výšku jejich ovládacích prvků. Samostatný PR je otevřený níže.
Conversation turn complete
User message

ten widget musíme upravit - je moc "tlustý":
i jako prázdný widget bez zobrazeného výsledku přesahuje text v kontejnerech
pokud je zobrazena indikativní cena, je to ještě horší, ten balast v podobě doplňujících textů je prostě moc, musíme to zredukovat. na widgetu by měl být místo Book a journey pouze H2/H3 napdis Fare checker (protože to je přesně to, co cestující hledají), ten text pod tím vymaž. a stejně tak vymaž i ten text pod zobrazenou cenou. zároveň zkontroluj, proč se nezobrazuje přibližná cena pro jízdu ve svátek, 25.12 - tuším, že tio bude nějaký software error v nastavení bank holiday surcharge
Assistant response
Zúžím obsah widgetu a zároveň dohledám cestu výpočtu bank holiday příplatku od nastavení až po veřejný odhad. Pak opravím příčinu, doplním regresní testy a připravím samostatný PR.
Thinking
Thinking
Thinking
Thinking
Thinking
Příčina ceny už je jasná: interval 24.–27. 12. se porovnává jako londýnský lokální čas, ale aktivní denní/sváteční příplatek má v cenovém enginu dosud nevyřešený výpočtový základ. Engine proto vrací cenu jako neúplnou a widget ji záměrně nezobrazí; nejde o posunuté datum ani samotné načtení nastavení. Základ příplatku nebudu domýšlet, protože to mění účtovanou cenu. V této změně zestručním widget a přidám regresní test i jasnější vysvětlení v nastavení.
Kompaktní widget a regresní test pro Vánoční interval jsou hotové; test potvrzuje, že časové okno se správně trefí, ale procentní příplatek zůstává nevypočitatelný. Doplnil jsem proto i upozornění do Fare Settings, aby tento stav nebyl zaměněn za chybu zadaného data. Aktualizuji otevřený PR #274, který už obsahuje nastavení widgetu.
Thinking
Thinking
Chceš, abych v dalším kroku doplnil výpočet denního/svátečního příplatku? Pokud ano, k jakému základu se má procento vztahovat?
bank holiday surcharge už máme nastavené, je pro to samostatná kategorie v settings - fare settings - bank holiday fare settings
Rozumím, kategorie i období jsou uložené; test potvrzuje, že se 25. 12. správně trefí. Problém je, že engine procento z této kategorie zatím nikam nepřičítá a místo toho označí cenu jako neúplnou. Abych mohl opravit výpočet bez odhadování obchodního pravidla: má se příplatek počítat jen z jízdného (Distance Slabs / minimum fare), nebo z celé ceny včetně poplatků?
Jen z jízdného, bez samostatných poplatků (Doporučeno)
Thinking
Thinking
Příplatky za denní čas i svátky se teď počítají jen ze základního jízdného po případném minimu, před slevami a bez samostatných poplatků. Vánoční příplatek už sám o sobě nezablokuje odhad; sváteční sazba má nadále přednost před denní. Ostatní nevyřešené položky mohou cenu stále ovlivnit.
Změny jsou v PR #274. Ověřeno: 660 testů prošlo, 7 přeskočeno; typecheck i build prošly.
Conversation turn cancelled
User message

skoro všude v settings máme tyto informativní řádky - podle mne je to zbytečné. projdi všechny interní stránky a odeber z nich informace o access, saves a podobně
Assistant response
Podívám se nejdřív na sdílené šablony a všechny interní stránky Settings, abych odstranil opakující se informační bannery bez zásahu do chybových hlášení nebo důležitých pokynů.
Thinking
Thinking
Našel jsem stejné vzory napříč Settings: potvrzení přístupu a uložení, obecné „configuration only“ boxy a opakované stavy, které už jsou uvedené přímo u nastavení. Odstraním tyto bannery, ale ponechám chyby, blokující upozornění a provozní stavy jako aktivní/neaktivní.
Check the current settings cleanup diff
Search assert\.match\([^\n]*Access granted|assert\.match\([^\n]*Fare settings saved|assert\.match\([^\n]*Changes saved as version|assert\.match\([^\n]*configuration only; this web layer does not apply|assert\.match\([^\n]*Configuration only
Conversation turn complete
User message
pokračuj a dokonči task
Assistant response
Thinking
Dokončím kontrolu všech Settings šablon a upravených testů, pak opravím případné regresní chyby a ověřím změny.
Thinking
The remaining failure is the expected capitalization mismatch in the toll-fee test. I’ll correct that assertion, rerun the test suite, then inspect the final diff and repository state.
The capitalization fix cleared that assertion, but the suite exposed another stale expectation: a POI-fee page test still expects the removed “not applied to booking prices” notice. I’m updating the test to reflect the intended cleaned-up UI, then I’ll rerun the suite.
Thinking
All 667 tests now pass (7 skipped because Chromium is unavailable), and the build and typecheck succeeded. I’m checking the branch and exact staged scope before publishing the settings cleanup to the existing PR.
Thinking
PR #274 is already merged, so these remaining Settings changes can’t be added to it. I’m checking the current main base and the repository’s PR template; I’ll publish the cleanup as a separate PR rather than modify the merged work.
Úklid Settings je dokončen a publikovaný v samostatném otevřeném PR; původní PR #274 už byl sloučen. 667 testů prošlo, 7 bylo přeskočeno kvůli chybějícímu Chromiu. Typecheck i build také prošly.
Conversation turn complete
User message

mám dvě otázky:
co když budu muset/chtít upravit cenu přijatého bookingu? jak to udělám? nešlo by tam někam dát button "amend fare/booking"?
to upozornění "preview only" je tam zbytečné, když se booking dělá přes administraci, tak je tam vždy souhlas zákazníka s cenou i s detaily přes telefon, nebo email, whatsapp...
Assistant response
Thinking
Prověřím současnou editaci bookingů a cenu/payment snapshot, protože „upravit cenu“ může zasáhnout i už vytvořený payment link nebo platbu. Zároveň najdu přesné místo upozornění z obrázku, abych ověřil, co lze bezpečně zjednodušit.
Thinking
Thinking
V booking detailu není zatím editace ceny ani údajů: uložený cenový snapshot je neměnný a v databázi je aktuálně jen jeden snapshot na booking. Odstraním zbytečné „Preview only“ upozornění; před návrhem tlačítka ověřuji ještě platební dopady, protože u nezaplaceného odkazu je nutné zneplatnit starý Stripe odkaz, a zaplacenou částku nelze bezpečně přepsat.
Thinking
Thinking
„Amend fare/booking“ zatím v systému není. Co má první verze tlačítka umožnit? Uložená cena je dnes neměnný snapshot, takže změna by se bezpečně ukládala jako nová verzovaná cena, ne přepisem historie.
Upravit booking a cenu vždy znovu spočítat z aktuálních pravidel (Doporučeno)
Thinking
Jak má první verze zacházet s platbou? Navrhuji dovolovat amend jen u bookingů, které ještě nejsou zaplacené; otevřený Stripe checkout se zneplatní a nový odkaz se po schválení změny vytvoří. U zaplacených bookingů by zatím zůstalo ruční dořešení rozdílu nebo refundace.
Omezit amend na nezaplacené bookingy (Doporučeno)
Thinking
Thinking
Thinking
Thinking
Díky, rozsah je jasný: editace booking detailů s přepočtem podle aktuálních pravidel, bez ručního přepsání ceny; první verze jen pro nezaplacené bookings. Teď navážu amend formulář na stávající validační a quote flow a zachovám každou starou cenu jako auditovatelnou verzi.
Thinking
The amendment flow is implemented; the latest test run exposed one test missing the route’s CSRF token and a view fixture missing its new amendment flag. I’m correcting those fixtures and will rerun the suite before reviewing the final diff.
Thinking
I also fixed two amendment UX edge cases and made payment-link queuing verify the booking generation under a row lock, preventing an expired link from being queued after a concurrent amendment. I’m rerunning tests, typecheck, and build against the final changes.
Hotovo: v detailu bookingu je nyní Amend fare / booking. Úprava přepočítá cenu podle aktuálních pravidel, uloží novou verzi fare snapshotu a zachová historii. Je dostupná jen pro nezaplacené, nearchivované a neuzavřené bookingy; před uložením vyžaduje potvrzení souhlasu zákazníka a u Stripe payment linku bezpečně zneplatní původní odkaz. U zaplacených bookingů je dál potřeba rozdíl řešit ručně. Odstranil jsem také hlášku „Preview only“ a opravil potvrzení po úspěšné změně.
Ověření: 671 testů prošlo, 7 přeskočeno kvůli chybějícímu Chromiu; typecheck i build prošly. Integrační testy nebyly spuštěny, protože TEST_DATABASE_URL není nastavené. Změny jsou lokálně necommitnuté; PR jsem neotevíral. Ключové файлы: /root/RideMatrix-WEB/src/services/new-bookings.ts, /root/RideMatrix-WEB/src/routes/bookings.ts и /root/RideMatrix-WEB/src/views/pages/bookings/detail.ejs.



## 2026-12-04 — Admin dashboard: module buttons, internal calendar, next 10 bookings

**Zadání (uživatel):** Zrušit stránku výběru modulů `/choose-role` jako dashboard. Moduly zobrazit jako tlačítka pod systémovou lištou. Odstranit upozornění „You are signed in as…“. Pod tlačítky týdenní interní kalendář a vedle něj 10 nejbližších bookingů. Pod kalendářem tlačítko „Open in new window“, pod bookingy „All live bookings“.

**Změny (větev `feat/admin-dashboard-buttons`):**
- `src/routes/dashboard.ts`: dashboard načítá moduly podle rolí, týdenní kalendář (`listBookingCalendarEvents`) a nejbližší bookingy.
- `src/views/pages/dashboard.ejs`: tlačítka modulů, týdenní přehled, seznam bookingů, tlačítka „Open in new window“ a „All live bookings“. Starší „Quick links“ zůstaly pod novým rozložením.
- `src/services/booking-calendar.ts`: nová `listNearestActiveBookings` (live statusy, nearchivované, od dneška, limit).
- `src/routes/account.ts`: `GET /choose-role` pro admina přesměruje na `/dashboard`. Upozornění odstraněno z `src/views/pages/choose-role.ejs`.
- `src/routes/auth-callback.ts`: `getLandingRoute` vrací `/dashboard` pro admina.
- `public/css/app.css`: styly pro nové rozložení dashboardu.
- Upraveny testy `workspaces.test.ts` a `exit.test.ts` (očekávají nový landing `/dashboard`); přidán test pro `listNearestActiveBookings`.

**Rozhodnutí / otevřené body:**
- Uživatel nerozhodl, zda „All live bookings“ má vést na `/bookings?view=all` (použito), nebo na užší filtr jen aktivních statusů.
- Uživatel nemusí být admin, ale má více rolí: stránka `/choose-role` zůstává pro ne-admin uživatele s více moduly.
- UX bude dále posuzováno podle používání.

**Ověření:** typecheck, build a unit testy prošly (po opravě testů). Integrační testy nebyly spuštěny. Vizuální kontrola v prohlížeči nebyla provedena.

## 2026-12-04 — Logout dead-end ("Unable to continue" on /exit)

**Problem:** After logout, the browser showed "Unable to continue" at `/exit` with no way forward. `POST /exit` failed CSRF validation (missing or stale token) and the 403 page had no links.

**Changes (branch `fix/exit-destination`):**
- `src/index.ts`: `/exit` and `/setup/exit` are exempt from CSRF validation, so logout always reaches `/access`. Trade-off: a third-party page can log the user out; it cannot change data.
- `src/views/pages/unavailable.ejs`: error page now links to "Go to RideMatrix home" and "Sign in again".
- `src/middleware/csrf-exit.test.ts`: logout is not blocked, other POSTs still are.

**Open:** Not yet verified in a live browser session.

**Follow-up (same branch): Exit left the previous user signed in.** `POST /exit` relied only on the `Set-Cookie` returned by the auth API. When the API failed or did not clear cookies, `rm_session` stayed in the browser and the previous user's session returned. Fix in `src/routes/exit.ts`: the browser session cookies (`rm_session`, `rm_refresh`) are now always cleared after logout, whatever the API result. Tests in `src/routes/exit.test.ts` updated. Open: the "Guest" label on the error page is the unauthenticated view of the 403 page; not investigated further.

## 2026-12-04 — Dashboard: week tiles and stacked live bookings

**Zadání:** Týdenní kalendář na dashboardu zobrazit jako dlaždice (jako pohled kalendáře), ne jako řádky. Pod ním 10 nejbližších live bookingů. Mezi tlačítky modulů a horní hranou viewportu přidat mezeru.

**Změny (větev `feat/dashboard-week-tiles`, základ `main` po PR #277):**
- `src/views/pages/dashboard.ejs`: sedm dlaždic dnů, každý booking jako kartička (čas, reference, trasa). „Open in new window“ v hlavičce kalendáře. Bookingy jsou pod kalendářem, ne vedle něj. „All live bookings“ v hlavičce sekce.
- `public/css/app.css`: nové styly `.dashboard-week*`, `.dashboard-nearest*`. Mezera nad tlačítky modulů (`margin: 1rem 0 1.25rem`). Starý `.dashboard-overview` (dvousloupcový layout) odstraněn. Pod 800 px jeden sloupec.

**Ověření:** typecheck, build a unit testy prošly (672 OK). Vizuálně v prohlížeči neověřeno.

## 2026-12-04 — Booking list row redesign and flight number

**Zadání:** Řádek bookingu přestavit podle Tailwind Play (lépe viditelné typ účtu, čas vyzvednutí, let). Doplnit flight number do New booking, pokud je pickup na letišti.

**Změny (větev `feat/booking-row-flight-number`):**
- Migrace `0066_booking_flight_number`: `customer_bookings.flight_number` (nullable, `A-Z0-9` 2–8 znaků).
- `src/services/new-bookings.ts`: pole `flightNumber` v draftu. Pro pickup typu „Managed airport“ povinné, jinak volitelné a validované. Normalizace na velká písmena bez mezer (`normaliseFlightNumber`). Ukládá se jen u odletové (outbound) nohy, zpáteční noha ho nemá.
- `src/views/pages/bookings/new.ejs`: pole „Flight number“ u pickupu, zobrazí se jen pro letiště.
- `src/services/booking-dashboard.ts`: `flightNumber` v záznamu řádku.
- `src/views/pages/bookings/index.ejs` + `public/css/app.css`: osm sloupců (ID + typ účtu, pasažér, datum a čas pickupu, trasa, let jako badge, platba a tarif, řidič, status). Typ účtu přesunut k ID, tarif pod platbou.
- Testy: `flightNumber` u fixtur s letištním pickupem, nový test normalizace. Unit testy: 673 OK.

**Otevřené body:**
- Flight number se zatím nezobrazuje na detailu bookingu ani v e-mailech.
- Dropoff na letišti nemá vlastní pole pro let.
- Migrace ani řádek nebyly vizuálně ani na živé DB ověřeny.

**Follow-up (same branch): dropoff flight, detail page and e-mails.**
- Migration `0067_booking_dropoff_flight_and_email_line`: `customer_bookings.dropoff_flight_number` (same format rule as `flight_number`). It also updates the stored `booking_received` template, but only when its body still equals the seeded default. Customised templates are not changed and need `{{flightLine}}` added by hand.
- New booking: optional “Flight number (optional)” under the dropoff airport. Pickup airport still requires a flight number.
- `flightLineText()` in `src/services/new-bookings.ts` builds `Flight: …` / `Drop-off flight: …` lines for the `flightLine` e-mail variable. It is used by the booking-received e-mail and resend. Return legs get no flight numbers.
- Booking detail page shows pickup and drop-off flights in section 3.
- Booking confirmation PDF (portal download, `src/services/booking-confirmation-pdf.ts`) lists Pickup/Drop-off flight when recorded. Verified by extracting text from a rendered sample. The receipt PDF (payment_paid) is unchanged.

## 2026-12-04 — New booking: return ride moved to block 3A

**Problem:** The "return journey" checkbox sat inside block 3 and was easy to miss.

**Change (branch `feat/new-booking-return-block`):** `src/views/pages/bookings/new.ejs` moves the checkbox (`#returnJourney`, label "Return ride requested") and the return date/time fields into a new section "3A. Return ride" between blocks 3 and 4. Public booking shows "Return journey". Field names, ids and JS hooks are unchanged; the JS queries the whole form. Test in `src/routes/bookings.test.ts` checks the order.

**Verification:** unit tests (674 pass) and build pass. The browser test `new-booking.browser.test.ts` was not run because Chromium is not installed.

## 2026-12-04 — Online booking request alert e-mail

**Zadání:** Po novém online booking requestu z webu poslat e-mail na nastavenou adresu.

**Změny (branch `feat/online-booking-request-alert`):**
- Migrace `0068_online_request_alert_email`: `booking_integration_settings.online_request_alert_email` (nullable, max 254 znaků).
- `src/services/booking-integration-settings.ts`: `normaliseAlertEmail`, `saveOnlineRequestAlertEmail`, pole `onlineRequestAlertEmail` v nastavení.
- `src/services/online-booking-alert.ts`: `sendOnlineBookingRequestAlert` a `buildOnlineRequestAlertMessage`. Odesílá přímo přes stávající SMTP konfiguraci (`createSmtpTransport` z `booking-delivery.ts`, nyní exportovaný).
- `src/routes/bookings.ts`: `POST /public-booking` volá alert po úspěšném uložení. Chyba se zaloguje a zákazníkovi se nezobrazí.
- `src/routes/booking-integration-settings.ts` + `booking-integrations-settings.ejs`: pole „Alert email address“ a `POST /settings/booking-integrations/online-alert`. Prázdná hodnota alerty vypne.

**Rozhodnutí / omezení:**
- Alert jde přímo, ne přes frontu `booking_delivery_outbox`. Fronta má CHECK na typy událostí a příjemce, takže by vyžadovala další migrace. Důsledek: bez retry při výpadku SMTP.
- Alert se odešle jen pro online bookingy, ne pro bookingy zadané dispečerem.
- Vyžaduje nakonfigurovaný a otestovaný e-mail (Messaging settings), jinak se zaloguje chyba.

**Ověření:** typecheck, build a unit testy (677 OK). Skutečné odeslání přes SMTP nebylo ověřeno.

## 2026-12-04 — Driver page: large status buttons and slider

**Zadání:** Na mobilu snadno ovladatelný status řidiče: velká tlačítka a slider.

**Změny (branch `feat/driver-status-slider`, stránka `/driver`):**
- `src/services/driver-bookings.ts`: `allowedDriverStatuses(previous)` vrací povolené přechody ze stavového automatu (stejná tabulka jako server kontrola).
- `src/views/pages/driver-bookings.ejs`: u každého bookingu slider „Slide to: <další status>“ (potáhnutí na konec odešle formulář, jinak se vrátí na 0; bez JS zůstává tlačítko), mřížka velkých tlačítek jen pro povolené statusy. „Request extras payment“ a „Finish ride“ jsou ve formuláři s popisem extras, částkou a poznámkami. „Finish ride“ se nezobrazí, dokud nejsou zaplacené extras.
- `public/css/app.css`: velké dotykové ovládání (min. výška 3,5 rem), slider 3,5 rem, mřížka do jednoho sloupce na úzkém displeji.
- Test: `allowedDriverStatuses` pokrývá přechody včetně koncového stavu.

**Ověření:** typecheck, build a unit testy (678 OK). Vzhled na mobilu nebyl ověřen v prohlížeči.

## 2026-12-04 — Passenger status SMS via Firetext

**Zadání (schváleno):** Stavové SMS pasažérovi přes Firetext. Přepínač pro každý status, šablony max. 160 znaků, jen pasažér, základní stavy doručení (Firetext řeší monitoring).

**Změny (branch `feat/firetext-sms`):**
- Migrace `0069_firetext_sms_status_messages`: kanál `sms` v `booking_delivery_outbox`, tabulky `sms_settings` (zapnuto, odesílatel, šifrovaný klíč) a `sms_live_status_settings` (přepínač a šablona pro každý status; výchozí zapnuté: En route, Arrived at pickup, Journey started, Arrived at destination).
- `src/services/firetext-sms.ts`: validace šablon (známé placeholdery, ≤160 znaků po dosazení), UK mobil ve formátu E.164 bez „+“, odeslání přes `https://www.firetext.co.uk/api/sendsms` (ID zprávy z hlavičky `X-Message`), zařazení do fronty v transakci řidiče, odeslání z workeru. Klíč šifrovaný přes `integration-config-crypto` (`STRIPE_CONFIG_ENCRYPTION_KEY`), chyby neobsahují klíč.
- `src/services/booking-delivery.ts`: worker zpracovává kanál `sms`. Vypnutá SMS nebo status se označí jako `skipped`. Příliš dlouhá zpráva selže a zobrazí se alert, nikdy se nezkrátí.
- `src/services/driver-bookings.ts`: každá změna statusu řidičem zařadí SMS pasažérovi.
- Nastavení v Booking integrations: zapnutí, odesílatel, API klíč, přepínač a šablona pro každý status, test SMS.
- Testy: `src/services/firetext-sms.test.ts` (šablony, čísla, formát požadavku, nezveřejnění klíče).

**Otevřené body:**
- Podle zadání se posílá jen pasažér. Souhlas (opt-in) se nekontroluje; čeká se na potvrzení právní strany.
- Doručenky: zatím se ukládá jen stav odeslání (`sent`/`failed`). Callback z Firetextu není implementován, záměrně podle zadání.
- Nezkoušeno proti živému Firetextu ani na databázi: migrace 0069 a odeslání SMS jsou jen jednotkově ověřené.
- Chybí test zařazení SMS při změně statusu řidičem.

## 2026-12-04 — Google review request 24 h after drop-off

**Zadání:** Přepínač v New booking (výchozí vypnuto) pro e-mail s žádostí o Google review 24 h po drop-off.

**Změny (branch `feat/google-review-request`, závisí na PR #284 — SMS):**
- Migrace `0070_google_review_request`: `customer_bookings.google_review_requested`, `booking_integration_settings.google_review_url` (jen `https://`), nový typ `google_review_request` v CHECK outboxu.
- New booking: checkbox „Email the passenger a Google review request 24 hours after drop-off (off by default)“ v interním formuláři. Uloží se na outbound nohu; zpáteční noha ho nemá.
- Drop-off = řidič nastaví „Arrived at destination“. Ve stejné transakci se zařadí e-mail s `available_at = drop-off + 24 h`. Odkaz se uloží do payloadu v okamžiku zařazení.
- Worker: před odesláním přeskočí, pokud je booking zrušený nebo archivovaný. Text e-mailu je v `src/services/google-review-request.ts`.
- Booking integrations: pole „Google review link“. Prázdné = žádost nejde odeslat (zařazení se přeskočí).

**Otevřené body:**
- Pokud řidič nikdy nenastaví „Arrived at destination“, žádost se nepošle.
- Bez URL v nastavení se žádost nezařadí tiše; dispečer to nevidí. Možné doplnit upozornění.
- Test zařazení v transakci řidiče zatím není (jen validace URL a text e-mailu).
- Nebylo ověřeno na databázi ani proti SMTP.

## 2026-12-04 — ETA in the En route SMS

**Zadání:** U statusu „En route“ poslat ETA k vyzvednutí, SMS zkrátit kvůli ETA.

**Změny (branch `feat/firetext-sms`):**
- `src/services/pickup-eta.ts`: ETA = čas „En route“ + doba jízdy z pozice řidiče na pickup (routing `createGoogleRoutesProvider`). Bez pozice se použije operační adresa provozovatele.
- `src/views/pages/driver-bookings.ejs`: při „En route“ se před odesláním načte GPS (`navigator.geolocation`, timeout 8 s). Při odmítnutí se pokračuje bez polohy.
- `src/routes/driver-bookings.ts`: čte `driverLatitude`/`driverLongitude`, neplatné hodnoty ignoruje.
- `src/services/driver-bookings.ts`: ETA a poloha se ukládají do audit záznamu statusu. ETA se předává do SMS.
- `src/services/firetext-sms.ts`: nový placeholder `{{eta}}` (výchozí „shortly“, když ETA chybí). Výchozí text „En route“ zkrácen na `RideMatrix: driver en route to pickup for {{reference}}. ETA {{eta}}.` (migrace 0069).

**Omezení:** poloha je jen v okamžiku kliknutí. Bez přístupu k poloze nebo bez routingu se ETA nepošle. Čas je odhad podle plánované trasy, ne živého provozu.
**Neověřeno:** v prohlížeči (GPS), proti Google Routes API a na databázi.


## 2026-12-04 — Booking widget: native embed instead of iframe

**Problém:** widget v iframe nedědí styly webu (vlastní font, barvy a pozadí z RideMatrix `app.css`, vlastní box).

**Změny (branch `feat/native-booking-widget`):**
- `src/views/partials/booking-widget-markup.ejs`: markup widgetu vyčleněn do partialu. Stránka `/booking-widget` ho dál používá.
- `GET /booking-widget?fragment=1` vrací jen markup (pro embed).
- `public/js/booking-widget.js`: logika jako `RideMatrixBookingWidget.mount(root, origin)`. Odeslání na `origin + /public-booking/widget/quote`. Bez `postMessage` resize.
- `public/js/booking-widget-embed.js`: místo iframe vloží markup do stránky, načte `css/booking-widget.css`, `google-map-preview.js` a `booking-widget.js`. Stejné jméno skriptu a `data-target`, takže stávající embed kód funguje.
- `public/css/booking-widget.css`: samostatný styl, všechna pravidla pod `.booking-widget`, font a barva textu se dědí z webu, akcent přes `--booking-widget-accent`.
- `src/middleware/widget-cors.ts`: CORS jen pro domény v `BOOKING_WIDGET_ALLOWED_ORIGINS` (https, bez cest), jen pro `/booking-widget` a `/public-booking/widget/quote`, bez credentials.
- Dokumentace a text v admin nastavení upraveny (už není iframe).

**Ověření:** typecheck, build a unit testy (688 OK). Vizuální náhled: markup s CSS v ukázkové stránce se stylem webu (Georgia, modrý pás) vyfocen headless Chrome. Widget správně dědí font a zarovnání.

**Nutné před nasazením:**
- Na serveru nastavit `BOOKING_WIDGET_ALLOWED_ORIGINS=https://partner.example` (bez toho cross-origin volání selžou).
- Google Maps browser klíč musí mít povolené referrery pro partnerské domény, jinak našeptávání adres na partnerském webu nebude fungovat.
- „Book Now“ je POST z partnerského webu na `/public-booking/start` (`target=_top`). Ověřit, že session cookie projde (SameSite).
- Neověřeno proti živému serveru a databázi; náhled jen se statickým markupem.
- Staré iframe embedy na cizích webech se po nasazení přepnou na nativní render bez úpravy kódu.

## 2026-12-04 — Booking change e-mail: vehicle make and model

**Problém:** E-mail o změně bookingu uváděl u vozidla jen SPZ (např. `SL66BVU`), ne model.

**Změna (branch `feat/booking-changed-vehicle-model`):** `src/services/licensing.ts` načítá `make` a `model` vozidla a hodnota změny je `Tesla Model S (SL66BVU)`. Helper `vehicleDisplay` (exportovaný kvůli testu). Zdrojem jsou obě místa, kde se zapisuje změna vozidla (přiřazení a odebrání). Šablona `booking_changed` se nemění, text vychází z `{{changes}}`.

**Ověření:** typecheck, build a unit testy (690 OK). Nevyzkoušeno v prohlížeči ani na databázi.

## 2026-12-04 — Change payment method of an unpaid booking

**Problém:** Typ platby se po uložení bookingu nedal změnit; v RideMatrixu není obecná editace bookingu.

**Změny (branch `feat/edit-booking-payment-method`):**
- Migrace `0071_booking_payment_method_changes`: audit tabulka `booking_payment_method_changes`.
- `src/services/booking-payment-method-change.ts`: `changeBookingPaymentMethod`. Pravidla jako u amendu ceny: jen nezaplacené, nearchivované, neuzavřené bookingy. Metoda musí být povolená v nastavení. Otevřená Stripe session se expiruje, `payment_checkout_revision` se zvýší, aby se starý odkaz nedal znovu poslat.
- `POST /bookings/:id/payment-method` (admin, CSRF, rate limit). Notice zprávy na detailu.
- Detail bookingu: formulář „Change payment method“ se zobrazí jen u upravitelných bookingů.

**Ověření:** typecheck, build a unit testy (690 OK). Nevyzkoušeno v prohlížeči ani proti Stripe a databázi.
**Otevřené:** změna na `payment-link` u bookingu bez e-mailu platebníka nic neodešle; odkaz se vytvoří až v plánovaném čase.

## 2026-12-04 — Return journey with its own addresses

**Problém:** Zpáteční jízda se jen automaticky obracela z odchozí trasy. Nebylo možné zadat jiné adresy a u letištního pickupu na zpátečce se nevyplňoval povinný flight number.

**Změny (branch `feat/return-journey-own-stops`):**
- Zpáteční jízda má vlastní pickup a dropoff (`returnStops`), včetně typu místa, letiště/POI/adresy a house name/number.
- Tlačítko „Reverse address“ zkopíruje odchozí trasu do zpáteční (pickup ↔ dropoff, včetně letových čísel). Pak lze adresy libovolně změnit.
- `returnFlightNumber` je povinné, pokud je zpáteční pickup letiště. `returnDropoffFlightNumber` je volitelné.
- Zpáteční validace jde přes stejnou `validateJourney` jako odchozí; chyby se mapují na pole `return*`.
- Zpáteční booking ukládá vlastní letová čísla místo `null`; e-mail „flight line“ je používá pro obě jízdy.
- Sdílený partial `src/views/partials/booking-stop-fieldset.ejs` pro odchozí i zpáteční zastávky.
- Via zastávky na zpátečce se stále převzetí z odchozí trasy v obráceném pořadí (netvoří se samostatně).

**Ověření:** typecheck a unit testy (691 OK), včetně browser testu formuláře. Nevyzkoušeno na produkci ani v plném e-mailovém toku.
**Otevřené:** po „Reverse address“ se u Google Places pole nemusí přepsat vizuálně (zdrojem je skrytý vstup `*Label`).

**Doplněno:** značka „R“ v přehledu bookingů (All Bookings i dashboard) u obou nohou zpáteční jízdy. Popisek ukazuje odkaz na druhou nohu (`journey_group_id`). Bez nové migrace.

## 2026-12-05 — ULEZ boundary metadata (TfL/GLA dataset)

**Změna:** `london-ulez-boundary.ts` doplněn zdrojem (data.gov.uk, GLA „London Wide Ultra Low Emission Zone 2023“), archivem (GeoJSON z data.london.gov.uk), licencí („No licence set“ na stránce datasetu), datem účinnosti 2023-08-29 a datem ověření 2026-12-05 (ověřil provozovatel). Geometrie je shodná s datasetem v repozitáři (22 prvků, stejné hranice).
**Testy:** upraveny asserce čekající na stav „Not provided / Unverified“ a blokaci ULEZ.
**Otevřené:** aktivace schedule ve formuláři vyžaduje potvrzení provozovatele. LEZ má vlastní metadata, která zůstávají beze změny.

## 2026-12-05 — Offer customer portal access after driver and vehicle assignment

**Změna:** na stránce přiřazení bookingu se po přiřazení řidiče a auta zobrazí nabídka „Enable customer portal access“, pokud zákazník portál ještě nemá. Nic se nezapíná automaticky; tlačítko volá stávající `POST /customers/:id/portal-access`.
**Ověření:** typecheck a unit testy (691 OK). Integrační test přiřazení vyžaduje DB a nebyl spuštěn. Po zapnutí se uživatel vrátí na detail zákazníka, ne na přiřazení.

## 2026-12-05 — Return ride discount

**Změna:** nové nastavení „Return ride discount“ (Yes/No + procenta) na stránce Fare surcharge settings, uložené v konfiguraci fare settings (`returnRideDiscount`). Sleva se počítá z ceny jízdy (ride fare) jen u return nohy. Outbound nohu neovlivní. Když má zákazník vlastní slevu, return sleva se neuplatní. Return sleva nahrazuje location discount na return noze.
**Ověření:** typecheck a unit testy (692 OK), včetně nového testu výpočtu. Nevyzkoušeno v prohlížeči ani na DB.

## 2026-12-05 — Send calendar file (ICS) to assigned driver

**Změna:** na detailu bookingu s přiřazeným řidičem tlačítko „Send ICS to driver“. Odešle e-mail řidiči s přílohou `.ics` (UID = reference, čas v Europe/London). Migrace `0072_driver_ics_delivery` přidává typ `driver_ics` do outboxu. Nahrazuje přímou synchronizaci, která vyžaduje OAuth.
**Ověření:** typecheck a unit testy (694 OK), včetně testů ICS (zima/léto, escapování). Nevyzkoušeno v prohlížeči ani na DB.

## 2026-12-07 — Public booking traveller layout, fare checker fee note, sign-in explanation

**Změny (branch `feat/booking-form-travel-layout-and-copy`):**
- `src/views/pages/bookings/new.ejs`: veřejný formulář má přepínač „I am travelling on this booking“ nad oběma bloky, takže pole Name/Phone/E-mail jsou zarovnaná. Interní formulář beze změny.
- `src/views/partials/booking-widget-markup.ejs`: pod indikativní cenou poznámka „Includes all applicable fees.“ (`booking-widget.css`, `app.css`).
- Vysvětlení pro přihlášené zákazníky: text na `public-booking/email.ejs` a v dlaždici „Create new booking“ na dashboardu. Formulář rezervace je sdílený s hosty a nečte přihlášení, proto se ověřuje e-mail.

**Ověření:** typecheck, unit testy (714 OK), browser testy formuláře a widgetu. Vizuálně ověřeno screenshotem.

## 2026-12-07 — Online booking alert e-mail through the delivery outbox

**Problém:** Alert o nové online rezervaci se odesílal přímo po uložení a při výpadku SMTP se ztratil (bez opakování).

**Změny (branch `feat/online-alert-outbox`):**
- Migrace `0074_online_request_alert_outbox`: outbox přijímá typ `online_request_alert` a příjemce `staff_alert`.
- `src/services/new-bookings.ts`: alert se zařadí do `booking_delivery_outbox` ve stejné transakci jako booking, jen pro veřejné rezervace a pokud je v Booking integrations nastavená adresa.
- `src/services/booking-delivery.ts`: worker odešle alert přes stávající SMTP a má stejné retry jako ostatní e-maily.
- `src/services/online-booking-alert.ts`: zůstává jen `buildOnlineRequestAlertMessage`; přímé odesílání odstraněno.
- `src/routes/bookings.ts`: přímé volání alertu odstraněno.

**Ověření:** typecheck, build a unit testy (714 OK). Integrační test veřejné rezervace (`new-bookings.integration.test.ts`) ověřuje zařazení alertu. Ostatní integrační testy v tomto souboru padají i na `main` (chybí povolená platební metoda v testovacích datech). Skutečné odeslání přes SMTP nebylo ověřeno.
**Otevřené:** alert čeká ve frontě, dokud není e-mail zapnutý; při výpadku se opakuje podle běžné logiky outboxu.

## 2026-12-07 — Booking integrations: channel sections (E-mail, SMS, WhatsApp)

**Změny (branch `feat/online-alert-outbox`):**
- `src/views/pages/booking-integrations-settings.ejs`: nová sekce **E-mail** (stav doručování, alert adresa a Google review link přesunuté z vlastních panelů, odkazy na On/Off a šablony), sekce **SMS (Firetext)** (původní formulář, přejmenovaný nadpis) a sekce **WhatsApp** (stav API a odkazy do Messaging).
- `src/routes/booking-integration-settings.ts`: předává `emailStatus` a `whatsappReady`.
- Nastavení se nemění, jen se seskupuje; konfigurace SMTP, šablon a WhatsApp zůstává v Messaging.

**Ověření:** typecheck, unit testy (715 OK), včetně nového testu pořadí sekcí a umístění formulářů.

## 2026-12-07 — Fare checker: one action button

**Změna:** Fare checker má jedno tlačítko. Bez ceny: „Get indicative price“. Po zobrazení ceny: „Book Now“, které odešle start formulář s tokenem. Samostatné tlačítko v sekci s cenou je pryč (`booking-widget-markup.ejs`, `public/js/booking-widget.js`).

**Ověření:** typecheck, unit testy, browser test widgetu (přepnutí textu). Odeslání start formuláře přes `submit()` v browser testu nepokryto.

## 2026-12-07 — Widget start: IP binding removed

Widget token už není vázaný na IP (`beginPublicBookingFlow(widgetToken)`). Token je jednorázový a platí hodinu; anonymní draft neobsahuje citlivá data. IP kontrola nechránila a způsobovala selhání startu při změně IP.

**Ověření:** typecheck, unit testy (715 OK), integrační test widgetu (3 OK).

## 2026-12-07 — Customer account booking route

**Změna:** Přihlášený zákazník s portálovým účtem vytváří booking na `/account/bookings/new` (dashboard). Bez e-mailového ověření. Manager (jméno, telefon, e-mail) je pouze pro čtení z CRM; passenger se dá měnit. Odeslání: `POST /account/bookings`, kalkulace: `POST /account/bookings/quote`. Veřejný quote handler vyextrahován do `respondPublicQuote`.
- `src/services/customer-portal.ts`: `getPortalCustomerIdForUser`.
- Nadpis „Your details“ odstraněn u veřejného formuláře.

**Ověření:** typecheck, unit testy, browser testy formuláře a widgetu, route testy účtu.

## 2026-12-07 — Handover: public anonymous flow, account booking route, routing fix, how-to

**Změny (merged to `main`):**
- #320, #322: anonymní veřejný tok (formulář → e-mail na konci → magic link → review → Send booking). Migrace `0075_public_booking_pending_submission`. Widget má jedno tlačítko („Get indicative price“ → „Book Now“). Token widgetu není vázán na IP.
- #323: zákaznický booking na `/account/bookings/new` bez ověřování e-mailu (`POST /account/bookings`, `POST /account/bookings/quote`). Manager je jen pro čtení z CRM, passenger editovatelný. Veřejný quote kód sdílený přes `respondPublicQuote`.
- #324: routa `/account/bookings/:bookingId` zachytávala `new` jako ID a vracela „Unable to continue“. Nenalezená ID nyní předávají `next()`. Regresní test v `customer-portal.test.ts`.
- #325: potvrzení rezervace pro účet vede zpět na `/account` („Back to your account“), ne na veřejný flow.
- #326: `howto.md` pro zákazníky (přihlášení, účet, nová rezervace, žádost o změnu, platba).

**Ověření:** typecheck a unit testy (718 OK) na každém PR. Ruční test provedl uživatel: veřejný booking flow po opravě e-mailového ověření a účet po opravě routingu. Doručení alert e-mailu na produkci nebylo potvrzeno.
**Otevřené:** popis prvotního nastavení VPS není v tomto repozitáři (viz README, `RideMatrix-VPS`). Migrace `0074` a `0075` se spouštějí při startu aplikace.

## 2026-12-08 — Partner management (phase 1 of partner handover)

**Změna:** Settings → Partners (jen `superuser`): přidání, úprava a deaktivace partnera (název, číslo licence, telefon, e-mail), pozvání uživatele partnera s rolí `partner` (magic link, jeden partner na uživatele, uživatel nesmí mít interní ani zákaznickou roli). Deaktivace odebere všechna partnerská propojení. Každá akce se zapisuje do `partner_operator_events`.
- Migrace `0076_partner_operators`: `partner_operators`, `partner_user_links`, `partner_operator_events`.
- `src/services/partner-operators.ts`, `src/routes/partner-operators.ts`, `src/views/pages/partner-operators.ejs`, odkaz v hubu Settings.

**Ověření:** typecheck, unit testy, route testy partnerů, integrační test služby proti Postgresu (5/5).
**Otevřené:** partnerský login a dashboard (fáze 3), předání zakázky (fáze 2).

## 2026-12-08 — Dispatcher override when the driver cannot update the booking status (open)

**Problém:** Stav zakázky mění jen aplikace řidiče. Když řidič nemůže stav aktualizovat (např. vybitý telefon), dispečer ho nemůže opravit:
- `live_status` zapisuje jen řidičský tok (`src/services/driver-bookings.ts:325`). Dispečer ho nemůže nastavit ani vrátit.
- `Completed` v `changeBookingStatus` vyžaduje `live_status = 'Ride finished'` a zaplacené extras (`src/services/booking-dashboard.ts:485`). Tlačítko „Complete booking“ se zobrazí jen v tomto stavu (`src/views/partials/booking-dashboard-table.ejs:111`).
- Zakázka tak zůstane aktivní se zaseklým stavem, například „En route“. Změna času z PR #318 se od prvního live statusu také zablokuje.

**Požadavek (musíme vyřešit):** Dispečer musí mít možnost ručně změnit stav zakázky, pokud selže změna stavu u řidiče. Změna musí být auditovaná (kdo, kdy, proč).

**Otevřené:**
- Co přesně smí dispečer: nastavit `live_status`, nebo jen dokončit zakázku s povinným důvodem?
- Vliv na extras a platbu u ručně dokončené zakázky.
- Zda informovat zákazníka a řidiče.
- Zda povolit změnu i u zaplacené zakázky.

## 2026-12-08 — CRM contacts: import, transfer to customer, e-mail campaigns

**Změna:** Dashboard → Customers → **Contacts** (`/crm/contacts`, jen admin). Import CSV (jméno, e-mail, telefon), duplicity se přeskakují, přenos kontaktu na registrovaného zákazníka (existující aktivní zákazník se stejným e-mailem se propojí, duplicita se nevytvoří), hromadný e-mail vybraným kontaktům s odhlašovacím odkazem.
- Migrace `0077_crm_contacts_and_campaigns`: `crm_contacts`, `crm_campaigns`, `crm_campaign_recipients`.
- `src/services/crm-contacts.ts`, `src/routes/crm-contacts.ts`, `src/views/pages/crm/`, `docs/crm-contacts.md`.

**Ověření:** typecheck, unit testy (727 OK), integrační test proti Postgresu (5/5), route test oprávnění.
**Otevřené:** skutečné odeslání e-mailu přes SMTP nebylo ověřeno. Právní základ pro marketing (souhlas nebo oprávněný zájem s odhlášením) musí potvrdit provozovatel před prvním odesláním.

## 2026-12-08 — Future tasks (backlog, not started)

- **Driver calendar: create entries.** Driver calendar should let the driver create their own entries (tasks and events), so they see their whole itinerary in one place next to assigned journeys. Open: storage (RideMatrix or the connected calendar provider), visibility to dispatchers, and whether personal entries sync back to the provider.
- **System status indicator from real VPS health.** The system status bar (`src/views/partials/system-status-bar.ejs`) shows "System status: Healthy" without checking the VPS. Make it reflect real host and service health, probably via Beszel (its API or agent data). Open: which metrics count as Healthy or Warning, how the web app reads Beszel (authenticated API from the server, not the browser), and what it shows when Beszel is unreachable.

## 2026-12-10 — Progress review: status of open items

- **Widget (vyřešeno):** nadpis „Fare checker“ je hotový. Text „Includes all applicable fees.“ pod indikativní cenou **zůstává** a je povinný: upozorňuje, že cena obsahuje všechny poplatky a tolls. Nic dalšího se v widgetu neměnilo.
- **Úprava bookingu:** na `main` existuje jen úprava celkové částky (Amend booking, `POST /bookings/:id/amend-fare`). Plná úprava detailů bookingu a přepočet ceny není sloučená; podrobnosti (co se mění, zda se přepočítá cena, potvrzení zákazníka) jsou ještě k rozhodnutí.
- **Dispečerské přepsání statusu zakázky (v PR, čeká na schválení):** v detailu bookingu u přiřazené zakázky lze nastavit další krok journey (jen dopředu, bez extras statusů). Povinný důvod, audit v `booking_live_status_audit` (`manualOverride`). „Ride finished“ dokončí booking, pokud nejsou nezaplacené extras. Pro ruční změnu se neposílají SMS pasažérovi ani žádost o recenzi.
- **Firetext doručenky:** zrušeno do doby, než se ověří API.
- **Google review:** správně. Bez odkazu v nastavení se žádost neodešle.
- **Payment link bez e-mailu platebníka:** správně. Neodešle se, dispečer to vyřeší ručně.
- **CRM kontakty:** odloženo, zatím neřešíme.
- **Partner (fáze 1, #331):** na `main`. Nasazení na VPS nelze ověřit: produkce není dostupná a repozitář VPS nemá záznam o nasazení po říjnu 2026.

## 2026-12-11 — IntelliFlight: štítek letu na řádku bookingu (první verze)

**Změna**
- Nový modul `src/modules/intelliflight/` (jediný vstup `index.ts`), jádro ho volá jen přes `src/modules/registry.ts` (extension point `flightBadges`, `runJob`). Dokumentace: `docs/intelliflight.md`.
- Licencovaný režim: barva štítku podle stavu z AeroDataBox (≤15 min zelená, >15 oranžová, >30 červená, diverted střídá červenou/oranžovou, cancelled černá, unknown zůstává modrá s textem „unknown“). Free režim: žádná volání API, modrý štítek s odkazem na PlaneFinder.
- Licence per provozovatel: tabulka `operator_module_entitlements` (migrace `0087`), přepínač v Plugins → IntelliFlight (`/plugins/intelliflight`). Cache `intelliflight_flight_status`, spotřeba API po provozovatelích `intelliflight_api_usage`.
- Polling v jobu `bookings:integrations` jen pro letištní vyzvednutí v okně ~24 h, častěji blíž příletu. Env: `AERODATABOX_RAPIDAPI_KEY`, `AERODATABOX_RAPIDAPI_HOST` (prázdné v `.env.example`).

**Otevřené**
- Před nabídnutím modulu třetím stranám ověřit podmínky RapidAPI/AeroDataBox pro redistribuci dat.
- Detailní fáze letu a notifikace (placený doplněk) nejsou součástí.
- Změna nebyla v tomto prostředí spuštěna (chyběl Node): je nutné pustit `npm run typecheck`, `npm test`, `npm run build`.

## 2026-12-29 — Platba: odkaz 24 h před pickupem, platit do pickup − 3 h

**Změna**
- Nové pravidlo (nahrazuje 36 h / pay-by pickup − 24 h): první odkaz se posílá 24 h před pickupem (nikdy dřív), zákazník musí zaplatit nejpozději 3 h před pickupem. V té chvíli se nezaplacený booking automaticky zruší (zůstává připnutý v „Next 10 live bookings“, Reinstate funguje dál) a zákazník dostane e-mail + SMS (`payment_missed`) o zrušení pro nezaplacení s výzvou, ať kontaktuje operátora.
- Odkaz žije do pickup − 3 h (≈ 21 h, v limitech Stripe 30 min – 24 h). Krátké notice: odkaz hned, min. 30 min; pokud je pickup − 3 h už v minulosti, platí stávající chování (30 min).
- Odstraněna úloha „payment missed v pickup − 24 h“. `payment_pay_by_at` slouží už jen jako krátká expirace u reinstate. Migrace `0090` (jen aditivní): neodeslané odkazy posune na pickup − 24 h, vynuluje staré pay-by, přepíše výchozí šablonu `payment_missed`. Bookingy, které už dostaly starou zprávu, dostanou při zrušení jen `payment_cancelled` (bez duplicit).

**Otevřené / neověřeno**
- Integrační testy s databází a reálný Stripe/Firetext nebyly spuštěny.
## 2026-12-12 — Platební lhůty, připnutí v „Next 10 live bookings“, Reinstate

**Změna**
- Časová osa platby (konstanty v `src/services/booking-payment-timeline.ts`, popis v `docs/booking-lifecycle.md`): odkaz se posílá nejdřív 36 h před pickupem, platit je nutné 24 h před pickupem (`payment_pay_by_at`), poté se odkaz zneplatní a zákazník dostane e-mail i SMS (`payment_missed`) s časem automatického zrušení (3 h před pickupem, Europe/London). Nezaplacený booking se ruší 3 h před pickupem. Krátké notice: platba ihned, odkaz min. 30 min, zrušení = max(pickup − 3 h, expirace odkazu).
- Dashboard „Next 10 live bookings“: navíc nad 10 řádky se připínají (a) nedokončené bookingy po pickupu, (b) bookingy zrušené kvůli nezaplacení, dokud je dispečer neobnoví nebo nestiskne „Handled / Dismiss“ (migrace `0089`).
- Nové akce: Reinstate booking, Send new payment link, Handled / Dismiss (detail bookingu i připnutý řádek, CSRF, audit).

**Otevřené / neověřeno**
- Skutečný Stripe, Firetext SMS a doručení e-mailů nebyly vyzkoušeny; integrační testy s DB nebyly spuštěny (chybí `TEST_DATABASE_URL`).

## 2026-12-29 — Settings → Booking integrations rozděleno na podmenu

**Změna (jen struktura, žádná změna chování nastavení)**
- `/settings/booking-integrations` přesměruje (302) na první podstránku. Podstránky `/settings/booking-integrations/<sekce>` mají každá vlastní URL a vlastní formulář/uložení: `online-booking`, `email`, `reviews`, `new-booking-notifications`, `companies-house`, `sms`, `whatsapp`, `ms365-calendar`, `google-driver-calendar`, `intelliflight`. Podmenu je v tomto pořadí, max. dvě úrovně.
- Stávající POST cesty (`/online-alert`, `/google-review`, `/sms`, `/calendar/*`, `/driver-google/*`, …) zůstaly, jen přesměrovávají zpět na svou podstránku. Superuser a CSRF platí na všech cestách.
- IntelliFlight byl později přesunut do menu Plugins (viz níže); přehled Integration readiness je nově na stránce Online booking.
- Hlášení (notice) pro SMS, Companies House, review a alert se nyní skutečně zobrazují (dřív nebyla na seznamu povolených).

**Otevřené**
- „Online booking restrictions“ dnes obsahuje jen časový limit (min. předstih); samostatný přepínač zapnuto/vypnuto zatím neexistuje, přidání by byla změna chování.
- V tomto prostředí (Windows) selhává `npm test` runner (`spawn tsx`) a `npm run build` (mkdir/cp); typecheck a testy dotčených souborů prošly.

## 2026-12-29 — Dashboard: shortcut buttons and Administration page

**Zadání (uživatel):** Pod hnědou lištu přidat tlačítka New booking, All customers, All drivers, Calendar a Administration. Quick links přesunout na samostatnou stránku Administration; dashboard má pod seznamem bookingů zůstat volné místo pro budoucí bloky.

**Změny:**
- `src/routes/dashboard.ts`: nový export `dashboardShortcutLinks` a admin-only `GET /administration`.
- `src/views/pages/administration.ejs`: původní Quick links beze změny.
- `src/views/pages/dashboard.ejs`: blok Quick links odstraněn, tlačítka přidána do řady modulů (wrap na úzkých displejích).
- `src/middleware/setup-gate.ts`: `/administration` je chráněná cesta.
- Upraveny testy `workspaces.test.ts` a docs (crm-contacts, vehicle-management, staff-directory).

## 2026-12-29 — Dashboard: pořadí a skupiny tlačítek v horní liště

**Zadání (uživatel):** Plugins | New booking, Calendar | All customers, All drivers, Staff | Administration | System settings, Tech support, Manage VPS, s viditelnými oddělovači.

**Změny:**
- `src/routes/dashboard.ts`: nová funkce `buildDashboardBarGroups` skládá už role-filtrované moduly a zkratky do skupin; prázdné skupiny se vynechají, takže oddělovač nikdy nevisí na kraji ani nejsou dva za sebou. Pravidla viditelnosti (role, `availableWorkspaceModules`) beze změny. Moduly mimo zadání (Driver journeys) jsou v poslední skupině.
- `src/views/pages/dashboard.ejs`: skupiny `.dashboard-modules__group`; `public/css/app.css`: oddělovač (svislá linka) jen mezi sousedními skupinami, wrap na úzkých displejích zachován.
- Staff odkazuje na existující `/staff` (modul Staff, role admin). Lištu používá jen dashboard (`administration.ejs` má vlastní jednotlačítkovou navigaci).
- Test: `src/routes/workspaces.test.ts`. Vizuální kontrola v prohlížeči neproběhla.
- Z bloku „Internal calendar — this week“ odstraněno tlačítko „Open in new window“ (nahrazuje ho tlačítko Calendar v liště). Nic jiného na něj neodkazovalo; stránka `/calendar` zůstala, CSS `.dashboard-calendar__header` se dál používá v sekci bookingů.

## 2026-12-29 — Nové menu Plugins (IntelliFlight přesunut)

- Nová položka pracovního prostoru **Plugins** (`/plugins`, pouze superuser): jedna stránka s kartami pluginů a filtrem All / Free / Premium / Enabled. Karta ukazuje název, popis, štítek Free/Premium, stav (Enabled / Disabled / Requires licence) a tlačítko Settings. Premium pluginy bez licence se zobrazují také (popis + nápověda k aktivaci).
- Registr modulů (`src/modules/registry.ts`) rozšířen o `meta` (name, description, tier, settingsRoute, licenceHint); nový plugin se na stránce objeví bez úprav stránky. Stav premium pluginu vychází z `operator_module_entitlements`.
- IntelliFlight nastavení přesunuto na `/plugins/intelliflight`; starý `/settings/booking-integrations/intelliflight` přesměrovává (GET 302, POST 307) a položka je odstraněna z podmenu Booking integrations. Chování IntelliFlight, superuser přístup a CSRF beze změny; štítek letu s odkazem na PlaneFinder funguje i bez licence.
- Pravidlo: provozní nastavení patří do Settings, volitelné moduly do Plugins; menu má max. 2 úrovně. Viz `docs/plugins.md`.
## GDPR: audit data bez e-mailů zaměstnanců
- Nové audit/history záznamy ukládají jen ID uživatele (`actor_user_id`, `created_by_user_id`, `updated_by_user_id` ...); UI zobrazuje krátké jméno (např. „Roman P“) dohledané při čtení, jinak „Former user“ / „Unknown user“ / „System“.
- Sdílený helper `src/services/actor-reference.ts` (`actorUserId`, `resolveActorLabels` s dávkovým dotazem + cache); guard test `src/services/actor-reference.test.ts`.
- Migrace `0088_audit_actor_user_ids`: aditivní, idempotentní (přidá `*_user_id`, zruší NOT NULL u starých e-mail sloupců, CHECK bez `@`, best-effort backfill). Staré e-mailové sloupce zůstávají, nezobrazují se.
- Login audit neukládá e-mail (úspěch: `account_id`; neúspěch bez shody: žádný identifikátor). Rate limiting je podle IP, beze změny.
- Doporučeno později: purge migrace, která staré `*_email` sloupce vynuluje/odstraní. Viz `docs/audit-actor-policy.md`.

## 2026-12-29 — Hotfix: migrace 0089 (COALESCE text/timestamptz)

- Příčina: `booking_status_audit.changed_at` je TEXT, `payment_expiry_cancelled_at` TIMESTAMPTZ; `COALESCE(max(changed_at), CURRENT_TIMESTAMP)` v 0089 padal (42804) a aplikace se na startu cyklila. Migrace 0089 nikdy neprošla na produkci, proto je upravena na místě.
- Oprava: pomocná `pg_temp.rm_try_timestamptz(text)` (neparsovatelná hodnota -> NULL -> fallback CURRENT_TIMESTAMP); stejně ošetřen výpočet času vyzvednutí (`service_date`/`service_time` jsou TEXT).
- Další nalezené chyby: `booking-payment-recovery.ts` (INSERT do `booking_status_audit` měl poškozený SQL) a `booking-automation.ts` (UPDATE na neexistující sloupec `payment_expiry_dismissed_by_email`).
- Ověřeno na reálném PostgreSQL (embedded, v19 beta): všechny migrace z prázdné DB (92) i z DB s daty (Cancelled/expired + audit řádky vč. neparsovatelného `changed_at`), opakované spuštění je no-op.
