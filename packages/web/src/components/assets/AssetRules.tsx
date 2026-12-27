/** 1つの値段と、経費にするしかた。まだ何も無い一覧と、値段を入れる前の登録画面に出す。 */
export function AssetRules() {
  return (
    <table className="plain-table asset-rules">
      <thead>
        <tr>
          <th>1つ（1組）の値段</th>
          <th>経費にするしかた</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th>10万円未満</th>
          <td>固定資産にせず、消耗品費などでその年の経費に</td>
        </tr>
        <tr>
          <th>10万円以上</th>
          <td>耐用年数に分けて、毎年少しずつ経費に</td>
        </tr>
        <tr>
          <th>20万円未満なら</th>
          <td>「一括償却」で、3年で3分の1ずつにもできる</td>
        </tr>
        <tr>
          <th>40万円未満なら</th>
          <td>
            「少額特例」で、その年にぜんぶ経費にもできる（青色申告だけ。2026年3月までに買った物は30万円未満）
          </td>
        </tr>
        <tr>
          <th>事務所などの礼金</th>
          <td>20万円以上なら、ふつう5年に分けて経費に。20万円未満は地代家賃などでその年の経費に</td>
        </tr>
      </tbody>
    </table>
  )
}
