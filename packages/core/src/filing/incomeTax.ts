import {
  yen,
  type BlueStatementReport,
  type DeductionBox,
  type DeductionKey,
  type DeductionWorksheet,
  type FilingSheetGroup,
  type FilingSheetItem,
  type IncomeTaxReturn,
} from '@kanean/shared'
import { ask, box, CHECKSUM_NOTE, known, money, screen, tableRow, text, wide } from './items.js'
import type { FilingProfile } from './sheet.js'
import { monthDay } from './statementItems.js'

/** 所得税。決算書の金額は引き継がれるので、控除と源泉徴収だけを入れる。 */
export function incomeTaxGroups(
  it: IncomeTaxReturn,
  bs: BlueStatementReport,
  profile: FilingProfile,
): FilingSheetGroup[] {
  const white = bs.summary.filingType === 'white'
  const { senju, blueDeduction } = bs.pl
  const { slips } = it.salary
  return [
    screen(
      'income_tax',
      'handover',
      '引継ぎ情報等の確認',
      [
        money('verify', '営業等の収入金額', it.businessRevenue),
        money('verify', '営業等の所得金額', it.businessIncome),
        ...(white ? [] : [money('verify', '青色申告特別控除額', blueDeduction.amount)]),
        ...(senju.amount !== 0 ? [money('verify', '専従者給与額の合計額', senju.amount)] : []),
        ...(bs.summary.familyDeduction !== 0
          ? [money('verify', '専従者控除額の合計額', bs.summary.familyDeduction)]
          : []),
      ],
      { guide: '違っていたら決算書へ戻って直す。合っていれば［所得税の申告書の作成画面へ］' },
    ),
    screen('income_tax', 'start', '申告する所得の選択等', [
      ask('本人の生年月日'),
      text('select', '申告する所得', '事業（営業等）', '最初から選ばれている'),
      ...(slips.length > 0
        ? [
            text(
              'select',
              '申告する所得（追加）',
              '給与',
              '選ばないと、源泉徴収票を入れる画面が出ない',
            ),
            text('select', '給与所得の源泉徴収票', slips.length === 1 ? '1枚のみ' : '2枚以上ある'),
            text(
              'select',
              '勤務先での年末調整',
              slips.some((s) => s.adjusted) ? '済んでいる' : '済んでいない',
            ),
          ]
        : []),
      ask(
        slips.length > 0
          ? '年金・株式・不動産など、ほかの所得'
          : '給与・年金・株式など、ほかの所得',
        it.otherIncome
          ? '「ある」と答えている。何の所得かを確かめて、ここで選ぶ。帳簿の税額には入っていない'
          : 'あればここで選ぶ。選ばないと、後で入力する画面が出ない',
      ),
      text('select', '青色申告の承認', white ? '承認を受けていない' : '承認を受けている'),
      text('select', '源泉徴収された収入', it.incomeDetail.length > 0 ? 'ある' : 'ない'),
    ]),
    ...salaryScreens(it),
    screen('income_tax', 'business', '事業所得の入力', businessItems(it, bs), {
      guide: '「収入・所得の入力」で「事業所得（営業等）」を開き、［補正する］を押す',
    }),
    screen('income_tax', 'deductions-1', '控除の入力（1/2）', [
      ...deductionItems(it, [
        'socialInsurance',
        'smallBusinessMutualAid',
        'lifeInsurance',
        'earthquakeInsurance',
        'casualtyLoss',
        'medical',
        'donation',
        'other',
      ]),
    ]),
    screen('income_tax', 'deductions-2', '控除の入力（2/2）', [
      ...deductionItems(it, [
        'spouse',
        'dependents',
        'specificRelatives',
        'widowSingleParent',
        'studentDisability',
      ]),
      // 引ききれなかった分は住民税から引かれるので、税額より多くても、控除額をそのまま入れる。
      ...(it.inputs.housingLoanCredit
        ? [
            money(
              'input',
              '住宅借入金等特別控除',
              yen(it.inputs.housingLoanCredit),
              '借入金の年末残高や住み始めた日から、コーナーで計算し直す',
            ),
          ]
        : []),
      ...it.losses.years.flatMap((y) =>
        y.amount === 0
          ? []
          : [
              money(
                'input',
                `本年分で差し引く繰越損失額（${y.year}年分の赤字）`,
                y.amount,
                '前の年の申告書の第四表に書いた、翌年へ繰り越す額。繰戻し還付を受けた分は除く',
              ),
            ],
      ),
      it.estimatedPrepaid !== 0
        ? money(
            'input',
            '予定納税額の合計額',
            it.estimatedPrepaid,
            '通知書の第1期分と第2期分の合計。まだ納めていなくても入れる',
          )
        : ask(
            '予定納税額の合計額',
            '「予定納税額の通知書」が届いていれば、第1期分と第2期分の合計。届いていなければ飛ばす',
          ),
    ]),
    screen('income_tax', 'result', '計算結果の確認', resultItems(it)),
    screen('income_tax', 'payment', it.refund > 0 ? '還付金の受取方法' : '納付方法等の入力', [
      it.refund > 0
        ? ask('受取口座', '本人名義の口座か、公金受取口座')
        : ask('納付方法', '振替納税・ダイレクト納付・クレジットカード・コンビニなど'),
    ]),
    screen('income_tax', 'resident', '財産債務調書、住民税等に関する事項', [
      ask('住民税の納め方', '給与から引いてもらうか、自分で納めるか'),
      ask('16歳未満の扶養親族', '所得税の控除は無いが、住民税のために入れる'),
      ...(it.openedOn === null
        ? [ask('事業税に関する事項', '廃業した年や、ほかの都道府県に事務所があるときだけ')]
        : [
            text(
              'select',
              '前年中の開（廃）業',
              '開業',
              '［事業税に関する入力を行う］に印を付けて開く',
            ),
            text('input', '開業した月日', monthDay(it.openedOn)),
          ]),
    ]),
    screen('income_tax', 'profile', '基本情報の入力', profileItems(profile)),
    screen('income_tax', 'send', 'マイナンバーの入力と送信', [
      ask('マイナンバー', '本人が画面に入力する。ほかの人や AI には渡さない'),
      ask(
        '申告書の見直しと送信',
        '控えの内容を確かめてから、本人がマイナンバーカードで送る。送ったら控えと入力データを保存する',
      ),
    ]),
  ].filter((g) => g.items.length > 0)
}

/** 源泉徴収票1枚につき1画面。年末調整が済んでいるかどうかで、開く画面が分かれる。 */
function salaryScreens({ salary }: IncomeTaxReturn): FilingSheetGroup[] {
  return salary.slips.map((s, i) =>
    screen(
      'income_tax',
      `salary/${i + 1}`,
      '給与所得の源泉徴収票の入力',
      [
        money('input', '支払金額', s.revenue),
        money('input', '源泉徴収税額', s.withholding),
        money('input', '社会保険料等の金額', s.socialInsurance),
        ...(s.adjusted
          ? [
              ask(
                '年末調整で受けた控除',
                '生命保険料・配偶者・扶養などは、源泉徴収票のとおりにこの画面で入れる。後の「控除の入力」では重ねて入れない',
              ),
            ]
          : []),
        s.payerAddress
          ? wide('支払者の住所（居所）又は所在地', s.payerAddress)
          : ask('支払者の住所（居所）又は所在地', '源泉徴収票の下の欄にある'),
        wide('支払者の氏名又は名称', s.payer),
        ...(i === salary.slips.length - 1
          ? [money('verify', '給与所得金額', salary.income, '一覧の画面で［入力終了］を押すと出る')]
          : []),
      ],
      {
        subject: s.payer,
        guide: `「収入・所得の入力」で「給与所得」を開き、［入力する（年末調整${s.adjusted ? '済み' : '未済'}）］を押す`,
      },
    ),
  )
}

function businessItems(it: IncomeTaxReturn, { summary }: BlueStatementReport): FilingSheetItem[] {
  const withheld = it.incomeDetail.flatMap((r) => {
    const at = tableRow('源泉徴収された収入の内訳', r.payerName ?? '売上先の分からない分')
    return [
      at.money('input', '収入金額', r.revenue),
      at.money('input', '源泉徴収税額', r.withholding),
      ...(r.payerAddress ? [at.wide('支払者の所在地', r.payerAddress)] : []),
      r.payerName
        ? at.wide('支払者の氏名又は名称', r.payerName)
        : at.ask(
            '支払者の氏名又は名称',
            '仕訳に取引先が付いていない。アプリの所得税の画面から付ける',
          ),
    ]
  })
  return [
    text(
      'select',
      '帳簿の種類',
      summary.qualifiedBooks
        ? '優良な電子帳簿（届出又は申請書を提出済）'
        : '会計ソフト等で作成した帳簿',
    ),
    ...(withheld.length > 0
      ? [
          ask(
            '源泉徴収された収入の種目（区分）',
            '原稿料・印税・講演料などから選ぶ。無ければ「その他」にして5文字以内で書く（デザイン料など）',
          ),
          ...withheld,
          money('verify', '源泉徴収税額の合計', yen(it.withholding - it.salary.withholding)),
          ...unpaidItems(it),
        ]
      : []),
    money('verify', '収入金額', it.businessRevenue),
    money('verify', '所得金額', it.businessIncome),
  ]
}

/** 還付になる年は、相手がまだ納めていない源泉徴収税額を分けて書く。 */
function unpaidItems({ declaredTax, unpaidWithholding }: IncomeTaxReturn): FilingSheetItem[] {
  if (declaredTax >= 0) return []
  const field = '未納付の源泉徴収税額'
  return unpaidWithholding > 0
    ? [
        money(
          'input',
          field,
          unpaidWithholding,
          '入金がまだの売上の分。申告するまでに入金されたら、その分を除く',
        ),
      ]
    : [
        ask(
          field,
          '年末までの報酬で、申告するときにも入金されていないものがあれば、その源泉徴収税額',
        ),
      ]
}

function resultItems(it: IncomeTaxReturn): FilingSheetItem[] {
  const basic = it.deductions.find((d) => d.key === 'basic')
  const { losses } = it
  const last = it.otherIncome ? 'ほかの所得を足した分だけ、この額と違う' : CHECKSUM_NOTE
  return [
    // 第四表を付ける年は、第一表の所得の合計が空欄になる。
    ...(losses.lossForm
      ? []
      : [
          money(
            'verify',
            '所得金額等の合計',
            it.incomeAfterLosses,
            losses.used > 0 ? '前の年からの赤字を引いた後の額' : null,
          ),
        ]),
    ...(losses.next > 0
      ? [
          money(
            'verify',
            '翌年以後に繰り越す損失額',
            losses.next,
            `第四表（損失申告用）はコーナーが作る。${it.year + 1}年分も続けて申告すると、所得から引ける`,
          ),
        ]
      : []),
    ...(basic ? [money('verify', '基礎控除', basic.amount)] : []),
    money('verify', '所得から差し引かれる金額の合計', it.totalDeductions),
    money('verify', '課税される所得金額', it.taxableIncome),
    money('verify', '所得税及び復興特別所得税の額', it.taxWithSurtax),
    ...(it.withholding !== 0 ? [money('verify', '源泉徴収税額', it.withholding)] : []),
    ...(it.estimatedPrepaid !== 0
      ? [
          money('verify', '申告納税額', it.declaredTax),
          money('verify', '予定納税額', it.estimatedPrepaid),
        ]
      : []),
    it.balance >= 0
      ? money('verify', '納める税金', it.payable, last)
      : money('verify', '還付される税金', it.refund, last),
  ]
}

/** 控除額だけを帳簿に入れているとき、コーナーで別に要るもの。 */
const DEDUCTION_HINTS: Readonly<Partial<Record<DeductionKey, string>>> = {
  socialInsurance: '「国民健康保険」「国民年金」などの種類ごとに、支払った額を入れる',
  smallBusinessMutualAid: '「小規模企業共済」「個人型確定拠出年金（iDeCo）」などの種類ごとに入れる',
  lifeInsurance: '控除証明書の、新旧と区分ごとの申告額から計算し直す',
  earthquakeInsurance: '控除証明書の支払額から計算し直す',
  spouse: '配偶者の氏名・生年月日・所得から計算し直す',
  dependents: '1人ずつ、氏名・続柄・生年月日から計算し直す',
  specificRelatives: '1人ずつ、氏名・続柄・生年月日・所得から計算し直す',
  widowSingleParent: '当てはまるほうを選ぶ',
  studentDisability: '当てはまる人の欄で選ぶ',
  casualtyLoss: '損害の内容と保険金から計算し直す',
  medical: '支払先ごとの医療費から計算し直す',
  donation: '寄附先ごとの日付と金額から計算し直す',
  other: '様式に欄が無い額です。「所得税」の画面で、控除の種類ごとに分け直してください',
}

/** 計算欄で決めた控除は支払額などを入れ、控除額はコーナーの計算と見比べる。使っていない控除は出さない。 */
function deductionItems(it: IncomeTaxReturn, keys: readonly DeductionKey[]): FilingSheetItem[] {
  return keys.flatMap((key) => {
    const d = it.deductions.find((b) => b.key === key)
    if (!d || d.amount === 0) return []
    const name = d.label.endsWith('控除') ? d.label : `${d.label}の控除`
    const result: Pick<DeductionBox, 'box' | 'label' | 'amount'> = {
      box: null,
      label: `${name}額`,
      amount: d.amount,
    }
    // 給与から引かれた社会保険料は、源泉徴収票の画面で入れている。ここでは自分で払った分だけを入れ、合計を見比べる。
    const fromSlips = key === 'socialInsurance' ? it.salary.socialInsurance : 0
    if (d.source === 'book')
      return [
        ...it.payments
          .filter((p) => p.box === key)
          .map((p) => money('input', `${name}（${p.name}）`, p.amount)),
        box('verify', result),
      ]
    if (d.source !== 'worksheet') {
      const own = yen(d.amount - fromSlips)
      return [
        ...(own > 0
          ? [box('input', { box: null, label: name, amount: own }, DEDUCTION_HINTS[key])]
          : []),
        ...(fromSlips > 0 ? [box('verify', result, '給与から引かれた分を含む')] : []),
      ]
    }
    return [...worksheetItems(key as keyof DeductionWorksheet, it.worksheet), box('verify', result)]
  })
}

/** 控除の計算欄に入れた事実。氏名・生年月日は帳簿に無いので、本人が入れる。 */
function worksheetItems(key: keyof DeductionWorksheet, w: DeductionWorksheet): FilingSheetItem[] {
  const paid = (rows: readonly (readonly [string, number])[]) =>
    rows.flatMap(([label, amount]) => (amount === 0 ? [] : [money('input', label, yen(amount))]))
  const people = (rows: readonly (readonly [string, number])[], note: string) =>
    rows.flatMap(([label, count]) => (count === 0 ? [] : [ask(`${label}（${count}人）`, note)]))
  switch (key) {
    case 'lifeInsurance': {
      const v = w.lifeInsurance!
      return paid([
        ['新制度・一般の生命保険料', v.newGeneral],
        ['旧制度・一般の生命保険料', v.oldGeneral],
        ['介護医療保険料', v.medicalCare],
        ['新制度・個人年金保険料', v.newPension],
        ['旧制度・個人年金保険料', v.oldPension],
      ])
    }
    case 'earthquakeInsurance': {
      const v = w.earthquakeInsurance!
      return paid([
        ['地震保険料', v.earthquake],
        ['旧長期損害保険料', v.oldLongTerm],
      ])
    }
    case 'widowSingleParent':
      return [
        text(
          'select',
          '寡婦・ひとり親',
          w.widowSingleParent!.status === 'widow' ? '寡婦' : 'ひとり親',
        ),
      ]
    case 'studentDisability': {
      const v = w.studentDisability!
      return [
        ...(v.student ? [text('select', '勤労学生', '該当する')] : []),
        ...people(
          [
            ['障害者', v.general],
            ['特別障害者', v.special],
            ['同居特別障害者', v.cohabitingSpecial],
          ],
          '本人・配偶者・扶養親族のうち、当てはまる人の欄で選ぶ',
        ),
      ]
    }
    case 'spouse':
      return [
        ask('配偶者の氏名・生年月日'),
        money('input', '配偶者の合計所得金額', yen(w.spouse!.income)),
      ]
    case 'dependents': {
      const v = w.dependents!
      return people(
        [
          ['一般の扶養親族', v.general],
          ['特定扶養親族・19〜22歳', v.specific],
          ['同居の老親等', v.elderlyCohabiting],
          ['そのほかの70歳以上の扶養親族', v.elderlyOther],
        ],
        '1人ずつ、氏名・続柄・生年月日を入れる',
      )
    }
    case 'specificRelatives':
      return w.specificRelatives!.incomes.flatMap((income, i) => [
        ask(`特定親族（${i + 1}人目）の氏名・続柄・生年月日`),
        money('input', `特定親族（${i + 1}人目）の合計所得金額`, yen(income)),
      ])
    case 'medical': {
      const v = w.medical!
      return [
        text(
          'select',
          '適用する医療費の控除',
          v.selfMedication ? 'セルフメディケーション税制' : '医療費控除',
        ),
        ...paid([
          ['支払った医療費', v.paid],
          ['補てんされる金額', v.reimbursed],
        ]),
        ask('支払先ごとの内訳', '医療を受けた人・支払先・金額。医療費通知のデータも読み込める'),
      ]
    }
    case 'donation': {
      const v = w.donation!
      return [
        ...paid([
          ['都道府県・市区町村に対する寄附金（ふるさと納税など）', v.furusato],
          ['そのほかの寄附金', v.other],
        ]),
        ask(
          '寄附先ごとの内訳',
          '寄附した日・種類・金額・寄附先。ふるさと納税は種類で「都道府県、市区町村に対する寄附金」を選ぶと、住民税の欄にも入る',
        ),
      ]
    }
    case 'casualtyLoss': {
      const v = w.casualtyLoss!
      return [
        ask('損害の原因・日付・資産の種類'),
        ...paid([
          ['損害金額', v.loss],
          ['保険金などで補てんされる金額', v.reimbursed],
          ['災害関連支出の金額', v.disasterRelated],
        ]),
      ]
    }
  }
}

const MISSING = '設定の「事業者」に入れると、ここに入る'

function profileItems(p: FilingProfile): FilingSheetItem[] {
  return [
    known('氏名（フリガナ）', p.ownerNameKana, MISSING),
    known('氏名（漢字）', p.ownerName, MISSING),
    known('電話番号', p.phone, MISSING),
    text('select', '納税地の区分', '住所地', '事業所を納税地にする届出をしていれば「事業所等」'),
    known('郵便番号', p.postalCode, MISSING),
    known('住所', p.address, MISSING),
    known('提出先税務署', p.taxOffice, MISSING),
    ask('翌年1月1日の住所', '引っ越していなければ、上と同じ'),
    p.industry ? wide('職業', p.industry) : ask('職業', MISSING),
    ...(p.businessName ? [wide('屋号・雅号', p.businessName, 30)] : []),
    ask('世帯主の氏名と、世帯主との続柄'),
  ]
}
