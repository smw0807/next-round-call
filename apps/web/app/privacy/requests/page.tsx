import type { Metadata } from "next";
import Link from "next/link";
import { privacyEmail, privacyOfficer } from "../contact";
import styles from "../privacy.module.css";

export const metadata: Metadata = { title: "개인정보 권리 행사 안내 | 다음판 콜?" };

// 계정 유무와 관계없이 본인 정보에 관한 요청을 보낼 수 있도록 안내한다.
const PrivacyRequestsPage = () => (
  <main className={`panel ${styles.document}`}>
    <h1>개인정보 권리 행사 안내</h1>
    <p className={styles.intro}>로그인 없이도 본인 정보의 열람·정정·삭제·처리정지, 동의 철회 또는 계정 삭제를 요청할 수 있습니다.</p>

    <section>
      <h2>직접 회원 탈퇴하기</h2>
      <p><Link href="/account/delete">회원 탈퇴 화면</Link>에서 로그인 계정을 확인하고 ‘탈퇴’를 입력해 삭제를 확정하세요.
        마지막 로그인 후 10분이 지났다면 다시 로그인해야 합니다. 로그인할 수 없는 경우에는 아래 이메일로 요청할 수 있습니다.</p>
    </section>

    <section>
      <h2>이메일로 요청하기</h2>
      <ol>
        <li>원하는 조치를 적어 주세요. 예를 들어 “내 계정과 개인 전적을 삭제하고 싶습니다”라고 쓸 수 있습니다.</li>
        <li>계정에 관한 요청은 가능하면 가입 이메일로 보내 주세요. 방 기록에 관한 요청은 사용한 닉네임과 게임을 한 대략적인 시각을 적어 주세요.</li>
        <li>아래 주소로 보내면 담당자가 요청 대상과 본인 여부를 확인한 뒤 처리 결과 또는 제한 사유를 회신합니다.
          대리인이 요청하면 대리 권한 확인 절차를 안내합니다.</li>
      </ol>
      <p>접수 담당은 개인정보 보호책임자 {privacyOfficer}입니다.{" "}
        <a href={`mailto:${privacyEmail}?subject=${encodeURIComponent("다음판 콜? 개인정보 권리 행사 요청")}`}>{privacyEmail}</a></p>
      <p className={styles.notice}>비밀번호, 이메일 인증 링크, 쿠키 값은 보내지 마세요. 닉네임만으로 본인을 확인하기 어려우면 필요한 정보를 따로 안내합니다.</p>
    </section>

    <section>
      <h2>계정과 방 기록의 삭제 범위</h2>
      <p>탈퇴하면 다음판 콜?의 로그인 계정과 개인 전적이 영구 삭제되고, 방에 남은 참가 기록에서 계정 연결이 해제됩니다.
        Google 로그인을 사용했어도 Google 계정은 계속 이용할 수 있습니다.</p>
      <p>개인 전적만 삭제해도 계정은 계속 사용할 수 있습니다. 방 기록은 마지막 활동 후 7일 동안 별도로 보관합니다.
        방에 남은 내 닉네임이나 게임 기록까지 삭제하고 싶다면 해당 방과 삭제하려는 항목을 함께 알려 주세요.</p>
    </section>

    <section>
      <h2>외부 상담과 분쟁조정</h2>
      <p>개인정보 침해 상담은 한국인터넷진흥원 <a href="tel:118">118</a>에서 받을 수 있습니다.
        분쟁조정을 원하면 <a href="https://www.privacy.go.kr/front/reqDis/reqDisStep1.do">개인정보 포털에서 분쟁조정을 신청</a>할 수 있습니다.</p>
    </section>

    <section aria-label="관련 안내"><Link href="/privacy">개인정보 처리방침 보기</Link></section>
  </main>
);

export default PrivacyRequestsPage;
