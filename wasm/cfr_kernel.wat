;; AlphaHoldem Native WebAssembly Discounted CFR+ Postflop Subgame Solver Kernel
;; Compiles via `node scripts/build-wasm.mjs` (wabt) -> `public/wasm/cfr_kernel.wasm`
(module
  (memory (export "memory") 64)

  ;; Helper: regret-match `n` float32 regrets at byte offset `regOff` into `outOff`
  (func $regret_match (param $regOff i32) (param $n i32) (param $outOff i32)
    (local $a i32)
    (local $sum f32)
    (local $r f32)
    (local $u f32)
    (local.set $sum (f32.const 0))
    (local.set $a (i32.const 0))
    (block $done1
      (loop $l1
        (br_if $done1 (i32.ge_s (local.get $a) (local.get $n)))
        (local.set $r (f32.load (i32.add (local.get $regOff) (i32.shl (local.get $a) (i32.const 2)))))
        (if (f32.lt (local.get $r) (f32.const 0))
          (then (local.set $r (f32.const 0)))
        )
        (f32.store (i32.add (local.get $outOff) (i32.shl (local.get $a) (i32.const 2))) (local.get $r))
        (local.set $sum (f32.add (local.get $sum) (local.get $r)))
        (local.set $a (i32.add (local.get $a) (i32.const 1)))
        (br $l1)
      )
    )
    (if (f32.gt (local.get $sum) (f32.const 1e-8))
      (then
        (local.set $u (f32.div (f32.const 1) (local.get $sum)))
        (local.set $a (i32.const 0))
        (block $done2
          (loop $l2
            (br_if $done2 (i32.ge_s (local.get $a) (local.get $n)))
            (f32.store
              (i32.add (local.get $outOff) (i32.shl (local.get $a) (i32.const 2)))
              (f32.mul
                (f32.load (i32.add (local.get $outOff) (i32.shl (local.get $a) (i32.const 2))))
                (local.get $u)
              )
            )
            (local.set $a (i32.add (local.get $a) (i32.const 1)))
            (br $l2)
          )
        )
      )
      (else
        (local.set $u (f32.div (f32.const 1) (f32.convert_i32_s (local.get $n))))
        (local.set $a (i32.const 0))
        (block $done3
          (loop $l3
            (br_if $done3 (i32.ge_s (local.get $a) (local.get $n)))
            (f32.store (i32.add (local.get $outOff) (i32.shl (local.get $a) (i32.const 2))) (local.get $u))
            (local.set $a (i32.add (local.get $a) (i32.const 1)))
            (br $l3)
          )
        )
      )
    )
  )

  ;; Helper: fast 2-action regret matching returning probability of action 1
  (func $regret_match_p1 (param $regOff i32) (result f32)
    (local $r0 f32)
    (local $r1 f32)
    (local $sum f32)
    (local.set $r0 (f32.max (f32.const 0) (f32.load (local.get $regOff))))
    (local.set $r1 (f32.max (f32.const 0) (f32.load (i32.add (local.get $regOff) (i32.const 4)))))
    (local.set $sum (f32.add (local.get $r0) (local.get $r1)))
    (if (result f32) (f32.gt (local.get $sum) (f32.const 1e-8))
      (then (f32.div (local.get $r1) (local.get $sum)))
      (else (f32.const 0.5))
    )
  )

  ;; Full Discounted CFR+ inner solver kernel
  (func (export "cfr_solve")
    (param $H i32)
    (param $V i32)
    (param $numHeroActs i32)
    (param $numBetActs i32)
    (param $facingBet i32)
    (param $villainCanStab i32)
    (param $iterations i32)
    (param $hasLockedFold i32)
    (param $P f32)
    (param $F f32)
    (param $stabSize f32)
    ;; Linear memory byte offsets
    (param $eqMatOff i32)
    (param $hWOff i32)
    (param $vWOff i32)
    (param $betSizesOff i32)
    (param $lockMaskOff i32)
    (param $hRegOff i32)
    (param $hStratSumOff i32)
    (param $hLastQOff i32)
    (param $vBetRegOff i32)
    (param $vStabRegOff i32)
    (param $hVsStabRegOff i32)
    (param $hCurOff i32)
    (param $vBetCallOff i32)
    (param $vStabProbOff i32)
    (param $hVsStabCallOff i32)
    (param $tmpQOff i32)

    (local $it i32)
    (local $i i32)
    (local $j i32)
    (local $a i32)
    (local $bIdx i32)
    (local $firstBetActIdx i32)
    (local $rowByteOff i32)
    (local $actByteOff i32)
    (local $vRowByteOff i32)
    (local $regByteOff i32)
    (local $linWeight f32)
    (local $evCheck f32)
    (local $evCallVsStab f32)
    (local $stabReachW f32)
    (local $hCall f32)
    (local $wj f32)
    (local $wi f32)
    (local $eq f32)
    (local $vilEq f32)
    (local $vs f32)
    (local $vc f32)
    (local $callPay f32)
    (local $b f32)
    (local $vAdd f32)
    (local $evBet f32)
    (local $evCall f32)
    (local $nodeV f32)
    (local $qVal f32)
    (local $evVilCall f32)
    (local $evVilCheck f32)
    (local $evVilStab f32)
    (local $pVal f32)

    (local.set $firstBetActIdx
      (select (i32.const 2) (i32.const 1) (local.get $facingBet))
    )

    (local.set $it (i32.const 1))
    (block $iterDone
      (loop $iterLoop
        (br_if $iterDone (i32.gt_s (local.get $it) (local.get $iterations)))
        (local.set $linWeight (f32.convert_i32_s (local.get $it)))

        ;; 1a) Hero regret-matched current strategy
        (local.set $i (i32.const 0))
        (block $hrmDone
          (loop $hrmLoop
            (br_if $hrmDone (i32.ge_s (local.get $i) (local.get $H)))
            (local.set $actByteOff (i32.shl (i32.mul (local.get $i) (local.get $numHeroActs)) (i32.const 2)))
            (call $regret_match
              (i32.add (local.get $hRegOff) (local.get $actByteOff))
              (local.get $numHeroActs)
              (i32.add (local.get $hCurOff) (local.get $actByteOff))
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $hrmLoop)
          )
        )

        ;; 1b) Villain call prob vs each bet size (or locked fold mask)
        (local.set $bIdx (i32.const 0))
        (block $vrmB
          (loop $vrmBLoop
            (br_if $vrmB (i32.ge_s (local.get $bIdx) (local.get $numBetActs)))
            (local.set $j (i32.const 0))
            (block $vrmJ
              (loop $vrmJLoop
                (br_if $vrmJ (i32.ge_s (local.get $j) (local.get $V)))
                (local.set $vRowByteOff (i32.shl (i32.add (i32.mul (local.get $bIdx) (local.get $V)) (local.get $j)) (i32.const 2)))
                (if (local.get $hasLockedFold)
                  (then
                    (local.set $vc
                      (select
                        (f32.const 0)
                        (f32.const 1)
                        (i32.load8_u (i32.add (local.get $lockMaskOff) (local.get $j)))
                      )
                    )
                  )
                  (else
                    (local.set $vc
                      (call $regret_match_p1
                        (i32.add (local.get $vBetRegOff) (i32.shl (local.get $vRowByteOff) (i32.const 1)))
                      )
                    )
                  )
                )
                (f32.store (i32.add (local.get $vBetCallOff) (local.get $vRowByteOff)) (local.get $vc))
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $vrmJLoop)
              )
            )
            (local.set $bIdx (i32.add (local.get $bIdx) (i32.const 1)))
            (br $vrmBLoop)
          )
        )

        ;; 1c) If OOP checked first, compute Villain IP stab prob & Hero vs-stab call prob
        (if (local.get $villainCanStab)
          (then
            (local.set $j (i32.const 0))
            (block $vsd
              (loop $vsl
                (br_if $vsd (i32.ge_s (local.get $j) (local.get $V)))
                (f32.store
                  (i32.add (local.get $vStabProbOff) (i32.shl (local.get $j) (i32.const 2)))
                  (call $regret_match_p1 (i32.add (local.get $vStabRegOff) (i32.shl (local.get $j) (i32.const 3))))
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $vsl)
              )
            )
            (local.set $i (i32.const 0))
            (block $hsd
              (loop $hsl
                (br_if $hsd (i32.ge_s (local.get $i) (local.get $H)))
                (f32.store
                  (i32.add (local.get $hVsStabCallOff) (i32.shl (local.get $i) (i32.const 2)))
                  (call $regret_match_p1 (i32.add (local.get $hVsStabRegOff) (i32.shl (local.get $i) (i32.const 3))))
                )
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $hsl)
              )
            )
          )
        )

        ;; 2) Hero action EVs & CFR+ regret/strategy updates
        (local.set $i (i32.const 0))
        (block $hDone
          (loop $hLoop
            (br_if $hDone (i32.ge_s (local.get $i) (local.get $H)))
            (local.set $rowByteOff (i32.shl (i32.mul (local.get $i) (local.get $V)) (i32.const 2)))
            (local.set $actByteOff (i32.shl (i32.mul (local.get $i) (local.get $numHeroActs)) (i32.const 2)))

            (if (i32.eqz (local.get $facingBet))
              (then
                ;; Action 0: Check
                (local.set $evCheck (f32.const 0))
                (local.set $evCallVsStab (f32.const 0))
                (local.set $stabReachW (f32.const 0))
                (local.set $hCall (f32.load (i32.add (local.get $hVsStabCallOff) (i32.shl (local.get $i) (i32.const 2)))))
                (local.set $j (i32.const 0))
                (block $chkDone
                  (loop $chkLoop
                    (br_if $chkDone (i32.ge_s (local.get $j) (local.get $V)))
                    (local.set $wj (f32.load (i32.add (local.get $vWOff) (i32.shl (local.get $j) (i32.const 2)))))
                    (local.set $eq (f32.load (i32.add (local.get $eqMatOff) (i32.add (local.get $rowByteOff) (i32.shl (local.get $j) (i32.const 2))))))
                    (local.set $vs (f32.load (i32.add (local.get $vStabProbOff) (i32.shl (local.get $j) (i32.const 2)))))
                    (local.set $evCheck
                      (f32.add (local.get $evCheck)
                        (f32.mul (local.get $wj)
                          (f32.mul (f32.sub (f32.const 1) (local.get $vs)) (f32.mul (local.get $P) (local.get $eq)))
                        )
                      )
                    )
                    (local.set $callPay
                      (f32.sub (f32.mul (f32.add (local.get $P) (f32.add (local.get $stabSize) (local.get $stabSize))) (local.get $eq)) (local.get $stabSize))
                    )
                    (local.set $evCheck
                      (f32.add (local.get $evCheck)
                        (f32.mul (local.get $wj) (f32.mul (local.get $vs) (f32.mul (local.get $hCall) (local.get $callPay))))
                      )
                    )
                    (local.set $evCallVsStab
                      (f32.add (local.get $evCallVsStab)
                        (f32.mul (local.get $wj) (f32.mul (local.get $vs) (local.get $callPay)))
                      )
                    )
                    (local.set $stabReachW (f32.add (local.get $stabReachW) (f32.mul (local.get $wj) (local.get $vs))))
                    (local.set $j (i32.add (local.get $j) (i32.const 1)))
                    (br $chkLoop)
                  )
                )
                (f32.store (local.get $tmpQOff) (local.get $evCheck))
                (if (f32.gt (local.get $stabReachW) (f32.const 1e-6))
                  (then
                    (local.set $nodeV (f32.mul (local.get $hCall) (local.get $evCallVsStab)))
                    (local.set $regByteOff (i32.add (local.get $hVsStabRegOff) (i32.shl (local.get $i) (i32.const 3))))
                    (f32.store (local.get $regByteOff)
                      (f32.max (f32.const 0) (f32.sub (f32.load (local.get $regByteOff)) (local.get $nodeV)))
                    )
                    (f32.store (i32.add (local.get $regByteOff) (i32.const 4))
                      (f32.max (f32.const 0)
                        (f32.add (f32.load (i32.add (local.get $regByteOff) (i32.const 4)))
                          (f32.sub (local.get $evCallVsStab) (local.get $nodeV))
                        )
                      )
                    )
                  )
                )
                ;; Bet sizes 1..k
                (local.set $bIdx (i32.const 0))
                (block $hbDone
                  (loop $hbLoop
                    (br_if $hbDone (i32.ge_s (local.get $bIdx) (local.get $numBetActs)))
                    (local.set $b (f32.load (i32.add (local.get $betSizesOff) (i32.shl (local.get $bIdx) (i32.const 2)))))
                    (local.set $evBet (f32.const 0))
                    (local.set $vRowByteOff (i32.shl (i32.mul (local.get $bIdx) (local.get $V)) (i32.const 2)))
                    (local.set $j (i32.const 0))
                    (block $hbJDone
                      (loop $hbJLoop
                        (br_if $hbJDone (i32.ge_s (local.get $j) (local.get $V)))
                        (local.set $wj (f32.load (i32.add (local.get $vWOff) (i32.shl (local.get $j) (i32.const 2)))))
                        (local.set $vc (f32.load (i32.add (local.get $vBetCallOff) (i32.add (local.get $vRowByteOff) (i32.shl (local.get $j) (i32.const 2))))))
                        (local.set $eq (f32.load (i32.add (local.get $eqMatOff) (i32.add (local.get $rowByteOff) (i32.shl (local.get $j) (i32.const 2))))))
                        (local.set $evBet
                          (f32.add (local.get $evBet)
                            (f32.mul (local.get $wj)
                              (f32.add
                                (f32.mul (f32.sub (f32.const 1) (local.get $vc)) (local.get $P))
                                (f32.mul (local.get $vc)
                                  (f32.sub (f32.mul (f32.add (local.get $P) (f32.add (local.get $b) (local.get $b))) (local.get $eq)) (local.get $b))
                                )
                              )
                            )
                          )
                        )
                        (local.set $j (i32.add (local.get $j) (i32.const 1)))
                        (br $hbJLoop)
                      )
                    )
                    (f32.store
                      (i32.add (local.get $tmpQOff) (i32.shl (i32.add (i32.const 1) (local.get $bIdx)) (i32.const 2)))
                      (local.get $evBet)
                    )
                    (local.set $bIdx (i32.add (local.get $bIdx) (i32.const 1)))
                    (br $hbLoop)
                  )
                )
              )
              (else
                ;; Facing bet F: Action 0 = Fold (0), Action 1 = Call F
                (f32.store (local.get $tmpQOff) (f32.const 0))
                (local.set $evCall (f32.const 0))
                (local.set $j (i32.const 0))
                (block $fcDone
                  (loop $fcLoop
                    (br_if $fcDone (i32.ge_s (local.get $j) (local.get $V)))
                    (local.set $wj (f32.load (i32.add (local.get $vWOff) (i32.shl (local.get $j) (i32.const 2)))))
                    (local.set $eq (f32.load (i32.add (local.get $eqMatOff) (i32.add (local.get $rowByteOff) (i32.shl (local.get $j) (i32.const 2))))))
                    (local.set $evCall
                      (f32.add (local.get $evCall)
                        (f32.mul (local.get $wj)
                          (f32.sub (f32.mul (f32.add (local.get $P) (local.get $F)) (local.get $eq)) (local.get $F))
                        )
                      )
                    )
                    (local.set $j (i32.add (local.get $j) (i32.const 1)))
                    (br $fcLoop)
                  )
                )
                (f32.store (i32.add (local.get $tmpQOff) (i32.const 4)) (local.get $evCall))

                ;; Raise sizes 2..k
                (local.set $bIdx (i32.const 0))
                (block $hrDone
                  (loop $hrLoop
                    (br_if $hrDone (i32.ge_s (local.get $bIdx) (local.get $numBetActs)))
                    (local.set $b (f32.load (i32.add (local.get $betSizesOff) (i32.shl (local.get $bIdx) (i32.const 2)))))
                    (local.set $vAdd (f32.max (f32.const 0) (f32.sub (local.get $b) (local.get $F))))
                    (local.set $evBet (f32.const 0))
                    (local.set $vRowByteOff (i32.shl (i32.mul (local.get $bIdx) (local.get $V)) (i32.const 2)))
                    (local.set $j (i32.const 0))
                    (block $hrJDone
                      (loop $hrJLoop
                        (br_if $hrJDone (i32.ge_s (local.get $j) (local.get $V)))
                        (local.set $wj (f32.load (i32.add (local.get $vWOff) (i32.shl (local.get $j) (i32.const 2)))))
                        (local.set $vc (f32.load (i32.add (local.get $vBetCallOff) (i32.add (local.get $vRowByteOff) (i32.shl (local.get $j) (i32.const 2))))))
                        (local.set $eq (f32.load (i32.add (local.get $eqMatOff) (i32.add (local.get $rowByteOff) (i32.shl (local.get $j) (i32.const 2))))))
                        (local.set $evBet
                          (f32.add (local.get $evBet)
                            (f32.mul (local.get $wj)
                              (f32.add
                                (f32.mul (f32.sub (f32.const 1) (local.get $vc)) (local.get $P))
                                (f32.mul (local.get $vc)
                                  (f32.sub
                                    (f32.mul (f32.add (local.get $P) (f32.add (local.get $b) (local.get $vAdd))) (local.get $eq))
                                    (local.get $b)
                                  )
                                )
                              )
                            )
                          )
                        )
                        (local.set $j (i32.add (local.get $j) (i32.const 1)))
                        (br $hrJLoop)
                      )
                    )
                    (f32.store
                      (i32.add (local.get $tmpQOff) (i32.shl (i32.add (i32.const 2) (local.get $bIdx)) (i32.const 2)))
                      (local.get $evBet)
                    )
                    (local.set $bIdx (i32.add (local.get $bIdx) (i32.const 1)))
                    (br $hrLoop)
                  )
                )
              )
            )

            ;; Node value, lastQ, regret update, linear DCFR strategy sum
            (local.set $nodeV (f32.const 0))
            (local.set $a (i32.const 0))
            (block $nvDone
              (loop $nvLoop
                (br_if $nvDone (i32.ge_s (local.get $a) (local.get $numHeroActs)))
                (local.set $qVal (f32.load (i32.add (local.get $tmpQOff) (i32.shl (local.get $a) (i32.const 2)))))
                (local.set $pVal (f32.load (i32.add (local.get $hCurOff) (i32.add (local.get $actByteOff) (i32.shl (local.get $a) (i32.const 2))))))
                (local.set $nodeV (f32.add (local.get $nodeV) (f32.mul (local.get $pVal) (local.get $qVal))))
                (f32.store (i32.add (local.get $hLastQOff) (i32.add (local.get $actByteOff) (i32.shl (local.get $a) (i32.const 2)))) (local.get $qVal))
                (local.set $a (i32.add (local.get $a) (i32.const 1)))
                (br $nvLoop)
              )
            )
            (local.set $a (i32.const 0))
            (block $ruDone
              (loop $ruLoop
                (br_if $ruDone (i32.ge_s (local.get $a) (local.get $numHeroActs)))
                (local.set $qVal (f32.load (i32.add (local.get $tmpQOff) (i32.shl (local.get $a) (i32.const 2)))))
                (local.set $pVal (f32.load (i32.add (local.get $hCurOff) (i32.add (local.get $actByteOff) (i32.shl (local.get $a) (i32.const 2))))))
                (local.set $regByteOff (i32.add (local.get $hRegOff) (i32.add (local.get $actByteOff) (i32.shl (local.get $a) (i32.const 2)))))
                (f32.store (local.get $regByteOff)
                  (f32.max (f32.const 0) (f32.add (f32.load (local.get $regByteOff)) (f32.sub (local.get $qVal) (local.get $nodeV))))
                )
                (local.set $regByteOff (i32.add (local.get $hStratSumOff) (i32.add (local.get $actByteOff) (i32.shl (local.get $a) (i32.const 2)))))
                (f32.store (local.get $regByteOff)
                  (f32.add (f32.load (local.get $regByteOff)) (f32.mul (local.get $linWeight) (local.get $pVal)))
                )
                (local.set $a (i32.add (local.get $a) (i32.const 1)))
                (br $ruLoop)
              )
            )

            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $hLoop)
          )
        )

        ;; 3) Update Villain regrets (unless fold-locked)
        (if (i32.eqz (local.get $hasLockedFold))
          (then
            (local.set $bIdx (i32.const 0))
            (block $vuBDone
              (loop $vuBLoop
                (br_if $vuBDone (i32.ge_s (local.get $bIdx) (local.get $numBetActs)))
                (local.set $b (f32.load (i32.add (local.get $betSizesOff) (i32.shl (local.get $bIdx) (i32.const 2)))))
                (local.set $vAdd
                  (select (f32.max (f32.const 0) (f32.sub (local.get $b) (local.get $F))) (local.get $b) (local.get $facingBet))
                )
                (local.set $a (i32.add (local.get $firstBetActIdx) (local.get $bIdx)))
                (local.set $vRowByteOff (i32.shl (i32.mul (local.get $bIdx) (local.get $V)) (i32.const 2)))

                (local.set $j (i32.const 0))
                (block $vuJDone
                  (loop $vuJLoop
                    (br_if $vuJDone (i32.ge_s (local.get $j) (local.get $V)))
                    (local.set $evVilCall (f32.const 0))
                    (local.set $stabReachW (f32.const 0))
                    (local.set $i (i32.const 0))
                    (block $vuIDone
                      (loop $vuILoop
                        (br_if $vuIDone (i32.ge_s (local.get $i) (local.get $H)))
                        (local.set $wi
                          (f32.mul
                            (f32.load (i32.add (local.get $hWOff) (i32.shl (local.get $i) (i32.const 2))))
                            (f32.load
                              (i32.add (local.get $hCurOff)
                                (i32.shl (i32.add (i32.mul (local.get $i) (local.get $numHeroActs)) (local.get $a)) (i32.const 2))
                              )
                            )
                          )
                        )
                        (if (f32.gt (local.get $wi) (f32.const 1e-8))
                          (then
                            (local.set $vilEq
                              (f32.sub (f32.const 1)
                                (f32.load
                                  (i32.add (local.get $eqMatOff)
                                    (i32.shl (i32.add (i32.mul (local.get $i) (local.get $V)) (local.get $j)) (i32.const 2))
                                  )
                                )
                              )
                            )
                            (local.set $evVilCall
                              (f32.add (local.get $evVilCall)
                                (f32.mul (local.get $wi)
                                  (f32.sub
                                    (f32.mul (f32.add (local.get $P) (f32.add (local.get $b) (local.get $vAdd))) (local.get $vilEq))
                                    (local.get $vAdd)
                                  )
                                )
                              )
                            )
                            (local.set $stabReachW (f32.add (local.get $stabReachW) (local.get $wi)))
                          )
                        )
                        (local.set $i (i32.add (local.get $i) (i32.const 1)))
                        (br $vuILoop)
                      )
                    )
                    (if (f32.gt (local.get $stabReachW) (f32.const 1e-8))
                      (then
                        (local.set $vc
                          (f32.load (i32.add (local.get $vBetCallOff) (i32.add (local.get $vRowByteOff) (i32.shl (local.get $j) (i32.const 2)))))
                        )
                        (local.set $nodeV (f32.mul (local.get $vc) (local.get $evVilCall)))
                        (local.set $regByteOff
                          (i32.add (local.get $vBetRegOff)
                            (i32.shl (i32.add (i32.mul (local.get $bIdx) (local.get $V)) (local.get $j)) (i32.const 3))
                          )
                        )
                        (f32.store (local.get $regByteOff)
                          (f32.max (f32.const 0) (f32.sub (f32.load (local.get $regByteOff)) (local.get $nodeV)))
                        )
                        (f32.store (i32.add (local.get $regByteOff) (i32.const 4))
                          (f32.max (f32.const 0)
                            (f32.add (f32.load (i32.add (local.get $regByteOff) (i32.const 4)))
                              (f32.sub (local.get $evVilCall) (local.get $nodeV))
                            )
                          )
                        )
                      )
                    )
                    (local.set $j (i32.add (local.get $j) (i32.const 1)))
                    (br $vuJLoop)
                  )
                )
                (local.set $bIdx (i32.add (local.get $bIdx) (i32.const 1)))
                (br $vuBLoop)
              )
            )
          )
        )

        ;; 4) Update Villain check-behind stab regrets when Hero is OOP and checked
        (if (local.get $villainCanStab)
          (then
            (local.set $j (i32.const 0))
            (block $vstDone
              (loop $vstLoop
                (br_if $vstDone (i32.ge_s (local.get $j) (local.get $V)))
                (local.set $evVilCheck (f32.const 0))
                (local.set $evVilStab (f32.const 0))
                (local.set $i (i32.const 0))
                (block $vstIDone
                  (loop $vstILoop
                    (br_if $vstIDone (i32.ge_s (local.get $i) (local.get $H)))
                    (local.set $wi
                      (f32.mul
                        (f32.load (i32.add (local.get $hWOff) (i32.shl (local.get $i) (i32.const 2))))
                        (f32.load (i32.add (local.get $hCurOff) (i32.shl (i32.mul (local.get $i) (local.get $numHeroActs)) (i32.const 2))))
                      )
                    )
                    (if (f32.gt (local.get $wi) (f32.const 1e-8))
                      (then
                        (local.set $vilEq
                          (f32.sub (f32.const 1)
                            (f32.load
                              (i32.add (local.get $eqMatOff)
                                (i32.shl (i32.add (i32.mul (local.get $i) (local.get $V)) (local.get $j)) (i32.const 2))
                              )
                            )
                          )
                        )
                        (local.set $hCall (f32.load (i32.add (local.get $hVsStabCallOff) (i32.shl (local.get $i) (i32.const 2)))))
                        (local.set $evVilCheck
                          (f32.add (local.get $evVilCheck) (f32.mul (local.get $wi) (f32.mul (local.get $P) (local.get $vilEq))))
                        )
                        (local.set $evVilStab
                          (f32.add (local.get $evVilStab)
                            (f32.mul (local.get $wi)
                              (f32.add
                                (f32.mul (f32.sub (f32.const 1) (local.get $hCall)) (local.get $P))
                                (f32.mul (local.get $hCall)
                                  (f32.sub (f32.mul (f32.add (local.get $P) (f32.add (local.get $stabSize) (local.get $stabSize))) (local.get $vilEq)) (local.get $stabSize))
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $vstILoop)
                  )
                )
                (local.set $vs (f32.load (i32.add (local.get $vStabProbOff) (i32.shl (local.get $j) (i32.const 2)))))
                (local.set $nodeV
                  (f32.add
                    (f32.mul (f32.sub (f32.const 1) (local.get $vs)) (local.get $evVilCheck))
                    (f32.mul (local.get $vs) (local.get $evVilStab))
                  )
                )
                (local.set $regByteOff (i32.add (local.get $vStabRegOff) (i32.shl (local.get $j) (i32.const 3))))
                (f32.store (local.get $regByteOff)
                  (f32.max (f32.const 0) (f32.add (f32.load (local.get $regByteOff)) (f32.sub (local.get $evVilCheck) (local.get $nodeV))))
                )
                (f32.store (i32.add (local.get $regByteOff) (i32.const 4))
                  (f32.max (f32.const 0)
                    (f32.add (f32.load (i32.add (local.get $regByteOff) (i32.const 4)))
                      (f32.sub (local.get $evVilStab) (local.get $nodeV))
                    )
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $vstLoop)
              )
            )
          )
        )

        (local.set $it (i32.add (local.get $it) (i32.const 1)))
        (br $iterLoop)
      )
    )
  )
)
